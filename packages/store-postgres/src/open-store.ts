import type { CollectionValidator } from "@maket/shared";
import type { Store } from "@maket/store";
import pg from "pg";
import { createPostgresStore } from "./postgres-store.js";
import { migratePostgresStore } from "./schema.js";

export interface OpenPostgresStoreOptions {
	/** libpq connection string of the application role. */
	url: string;
	/** The tenant the Store serves. */
	tenantId: string;
	/** Called with the error of a connection cut while idle in the pool. */
	onIdleError: (error: Error) => void;
	/** The collection validator of the library. */
	collectionValidator?: CollectionValidator;
}

export interface OpenedPostgresStore {
	store: Store;
	/** Close the Store, then end its pool. */
	close(): Promise<void>;
}

/** The application name of the pool unless the connection string names one. */
export const SERVER_APPLICATION_NAME = "maket-server";

/**
 * Open a pool of the application role and a Store of one tenant on it. The
 * pool listens to the errors of its idle connections; a refused role or
 * schema ends the pool before the error is thrown.
 */
export async function openPostgresStore(
	options: OpenPostgresStoreOptions,
): Promise<OpenedPostgresStore> {
	const pool = new pg.Pool({
		application_name: SERVER_APPLICATION_NAME,
		connectionString: options.url,
	});
	pool.on("error", (error) => options.onIdleError(error));
	let store: Store;
	try {
		store = await createPostgresStore({
			pool,
			tenantId: options.tenantId,
			collectionValidator: options.collectionValidator,
		});
	} catch (error) {
		await pool.end().catch(() => {});
		throw error;
	}
	return {
		store,
		async close() {
			try {
				await store.close();
			} finally {
				await pool.end();
			}
		},
	};
}

export interface InstallPostgresStoreOptions {
	/** Directory of the Unix socket, or host name. */
	host: string;
	port: number;
	/** A superuser role that creates the other roles and the database. */
	bootstrapRole: string;
	ownerRole: string;
	applicationRole: string;
	database: string;
}

const IDENTIFIER = /^[a-z_][a-z0-9_]{0,62}$/;

function identifier(value: string): string {
	if (!IDENTIFIER.test(value))
		throw new Error(`"${value}" is not a plain PostgreSQL identifier.`);
	return value;
}

/**
 * Create the owner and application roles and the database when missing, then
 * bring the schema to the version of this package as the owner role.
 */
// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
// An installation drives its database connections step by step.
export async function installPostgresStore(
	options: InstallPostgresStoreOptions,
): Promise<void> {
	const owner = identifier(options.ownerRole);
	const application = identifier(options.applicationRole);
	const database = identifier(options.database);
	const bootstrap = new pg.Client({
		host: options.host,
		port: options.port,
		user: identifier(options.bootstrapRole),
		database: "postgres",
	});
	await bootstrap.connect();
	try {
		for (const role of [owner, application]) {
			const { rowCount } = await bootstrap.query(
				"SELECT 1 FROM pg_roles WHERE rolname = $1",
				[role],
			);
			if (!rowCount)
				await bootstrap.query(
					`CREATE ROLE ${role} LOGIN NOSUPERUSER NOBYPASSRLS`,
				);
		}
		const { rowCount } = await bootstrap.query(
			"SELECT 1 FROM pg_database WHERE datname = $1",
			[database],
		);
		if (!rowCount)
			await bootstrap.query(`CREATE DATABASE ${database} OWNER ${owner}`);
	} finally {
		await bootstrap.end();
	}
	const ownerPool = new pg.Pool({
		host: options.host,
		port: options.port,
		user: owner,
		database,
		max: 1,
	});
	try {
		await migratePostgresStore(ownerPool, { applicationRole: application });
	} finally {
		await ownerPool.end();
	}
}
