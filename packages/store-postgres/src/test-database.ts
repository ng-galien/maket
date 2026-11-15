import crypto from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { migratePostgresStore } from "./schema.js";

/** The throwaway instance that scripts/test-postgres.mjs created. */
export interface TestDatabase {
	directory: string;
	port: number;
	database: string;
	roles: {
		bootstrap: string;
		owner: string;
		application: string;
		superuser: string;
		bypass: string;
		member: string;
	};
}

export function testDatabase(): TestDatabase {
	const raw = process.env.MAKET_TEST_POSTGRES;
	if (!raw)
		throw new Error(
			"The PostgreSQL Store tests run on a throwaway instance: npm run test:postgres.",
		);
	const database = JSON.parse(raw) as TestDatabase;
	if (!existsSync(join(database.directory, `.s.PGSQL.${database.port}`)))
		throw new Error(
			`No throwaway PostgreSQL socket in ${database.directory}; refusing any other instance.`,
		);
	return database;
}

export function testPool(
	role: keyof TestDatabase["roles"],
	applicationName = `maket-${role}`,
	databaseName?: string,
	max = 4,
): pg.Pool {
	const database = testDatabase();
	return new pg.Pool({
		host: database.directory,
		port: database.port,
		database: databaseName ?? database.database,
		user: database.roles[role],
		application_name: applicationName,
		max,
	});
}

let migration: Promise<void> | undefined;

/** The schema at the version of the package, migrated once per test file. */
export function migratedSchema(): Promise<void> {
	migration ??= (async () => {
		const owner = testPool("owner");
		try {
			await migratePostgresStore(owner, {
				applicationRole: testDatabase().roles.application,
			});
		} finally {
			await owner.end();
		}
	})();
	return migration;
}

export function newTenant(): string {
	return `tenant-${crypto.randomUUID()}`;
}
