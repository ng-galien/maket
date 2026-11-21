import { AsyncLocalStorage } from "node:async_hooks";
import {
	type CollectionValidator,
	createCollectionValidator,
} from "@maket/shared";
import type { Store } from "@maket/store";
import type { Pool, PoolClient } from "pg";
import { createAnnotationRepository } from "./annotation-repository.js";
import { createAssetRepository } from "./asset-repository.js";
import { createCharteRepository } from "./charte-repository.js";
import { createCollectionCursorRepository } from "./collection-cursor-repository.js";
import { createCollectionRepository } from "./collection-repository.js";
import { createDocumentRepository } from "./document-repository.js";
import { createDocumentStateRepository } from "./document-state-repository.js";
import type { Implementation } from "./implementation.js";
import { assertApplicationRole } from "./role-check.js";
import {
	createSession,
	type Session,
	type TenantScope,
	tenantScope,
} from "./session.js";
import { createStructuredWorkspaceRepository } from "./structured-workspace-repository.js";

export interface PostgresStoreOptions {
	/** Connections of the application role; the pool belongs to the caller. */
	pool: Pool;
	/** The opaque identifier of the tenant the Store serves. */
	tenantId: string;
	/** The collection validator of the library; a new one by default. */
	collectionValidator?: CollectionValidator;
}

type Repositories = Implementation<Omit<Store, "transaction" | "close">>;

/** The open transaction a call belongs to; `open` turns false at its end. */
interface TransactionContext {
	client: PoolClient;
	session: Session;
	open: boolean;
	/** Run one step on the connection after the steps already queued. */
	step<T>(work: () => Promise<T>): Promise<T>;
}

const NUL_ERRORS = new Set(["22021", "22P05"]);

/**
 * A Store for one tenant on PostgreSQL. Each call outside a transaction runs
 * in its own database transaction on a connection of the pool; the calls of
 * an open transaction run one after another on its connection, each inside a
 * savepoint so that a failed call leaves the transaction usable.
 */
export async function createPostgresStore(
	options: PostgresStoreOptions,
): Promise<Store> {
	return await createScopedPostgresStore(options, tenantScope);
}

// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
// Store composition intentionally assembles every focused PostgreSQL repository.
export async function createScopedPostgresStore(
	options: PostgresStoreOptions,
	scopeOf: (tenant: string) => TenantScope,
): Promise<Store> {
	if (typeof options.tenantId !== "string" || options.tenantId === "")
		throw new Error("A PostgreSQL Store needs a non-empty tenant identifier.");
	await assertApplicationRole(options.pool);
	const scope = scopeOf(options.tenantId);
	const repositories: Repositories = {
		...createDocumentRepository(scope),
		...createCharteRepository(scope),
		...createCollectionRepository(
			scope,
			options.collectionValidator ?? createCollectionValidator(),
		),
		...createCollectionCursorRepository(scope),
		...createDocumentStateRepository(scope),
		...createStructuredWorkspaceRepository(scope),
		...createAssetRepository(scope),
		...createAnnotationRepository(scope),
	};
	return composeStore(options, repositories);
}

function composeStore(
	options: PostgresStoreOptions,
	repositories: Repositories,
): Store {
	const transactions = new AsyncLocalStorage<TransactionContext>();
	const inFlight = new Set<Promise<unknown>>();
	let closed = false;
	let savepoints = 0;

	async function connect(): Promise<Borrowed> {
		const borrowed = borrow(await options.pool.connect());
		const { client } = borrowed;
		try {
			await client.query("BEGIN");
			await client.query("SELECT set_config('maket.tenant_id', $1, true)", [
				options.tenantId,
			]);
		} catch (error) {
			borrowed.release(await rollback(client));
			throw error;
		}
		return borrowed;
	}

	async function onConnection<T>(
		work: (client: PoolClient, session: Session) => Promise<T>,
	): Promise<T> {
		const borrowed = await connect();
		const { client } = borrowed;
		let discard = false;
		try {
			const result = await work(
				client,
				createSession(client, options.tenantId),
			);
			await client.query("COMMIT");
			return result;
		} catch (error) {
			discard = await rollback(client);
			throw error;
		} finally {
			borrowed.release(discard);
		}
	}

	function standalone<T>(work: (session: Session) => Promise<T>): Promise<T> {
		return onConnection((_client, session) => work(session));
	}

	async function savepoint<T>(
		client: PoolClient,
		work: () => Promise<T>,
	): Promise<T> {
		const name = `maket_${++savepoints}`;
		await client.query(`SAVEPOINT ${name}`);
		try {
			const result = await work();
			await client.query(`RELEASE SAVEPOINT ${name}`);
			return result;
		} catch (error) {
			await client.query(`ROLLBACK TO SAVEPOINT ${name}`);
			await client.query(`RELEASE SAVEPOINT ${name}`);
			throw error;
		}
	}

	function track<T>(promise: Promise<T>): Promise<T> {
		inFlight.add(promise);
		const forget = () => inFlight.delete(promise);
		promise.then(forget, forget);
		return promise;
	}

	function call<T>(work: (session: Session) => Promise<T>): Promise<T> {
		if (closed)
			return Promise.reject(new Error("The PostgreSQL Store is closed."));
		const context = transactions.getStore();
		const running = context?.open
			? context.step(() =>
					savepoint(context.client, () => work(context.session)),
				)
			: standalone(work);
		return track(running.catch(explicitNulError));
	}

	async function runTransaction<T>(
		client: PoolClient,
		session: Session,
		operation: () => Promise<T>,
	): Promise<T> {
		let queue: Promise<unknown> = Promise.resolve();
		const context: TransactionContext = {
			client,
			session,
			open: true,
			step(work) {
				const next = queue.then(work, work);
				queue = next.catch(() => {});
				return next;
			},
		};
		try {
			return await transactions.run(context, operation);
		} finally {
			for (let settled = queue; ; settled = queue) {
				await settled;
				if (settled === queue) break;
			}
			context.open = false;
		}
	}

	const store = {} as Store;
	for (const [name, method] of Object.entries(repositories)) {
		(store as unknown as Record<string, unknown>)[name] = (
			...args: unknown[]
		) =>
			call((session) =>
				(method as (...values: unknown[]) => Promise<unknown>)(
					session,
					...args,
				),
			);
	}
	store.transaction = <T>(operation: () => Promise<T>): Promise<T> => {
		if (closed)
			return Promise.reject(new Error("The PostgreSQL Store is closed."));
		const context = transactions.getStore();
		if (context?.open)
			return track(
				context.step(() =>
					savepoint(context.client, () =>
						runTransaction(context.client, context.session, operation),
					),
				),
			);
		return track(
			onConnection((client, session) =>
				runTransaction(client, session, operation),
			),
		);
	};
	store.close = async () => {
		closed = true;
		await Promise.allSettled([...inFlight]);
	};
	return store;
}

/** A connection taken from the pool, listened to while the Store holds it. */
interface Borrowed {
	client: PoolClient;
	/** Return the connection to the pool, or destroy it when `discard` is true
	 * or the server cut it while it was held. */
	release(discard: boolean): void;
}

/**
 * Listen to the errors of `client` while it is held: the pool listens only
 * to its idle connections, and an error event without a listener is raised
 * in the process. A cut connection keeps its listener until it is destroyed.
 */
function borrow(client: PoolClient): Borrowed {
	let cut = false;
	const onError = () => {
		cut = true;
	};
	client.on("error", onError);
	return {
		client,
		release(discard) {
			if (discard || cut) {
				client.release(true);
				return;
			}
			client.off("error", onError);
			client.release();
		},
	};
}

/** End the transaction of `client`; true when the connection must be
 * discarded because its state is no longer known. */
async function rollback(client: PoolClient): Promise<boolean> {
	try {
		await client.query("ROLLBACK");
		return false;
	} catch {
		return true;
	}
}

function explicitNulError(error: unknown): never {
	const code = (error as { code?: unknown } | null)?.code;
	if (typeof code === "string" && NUL_ERRORS.has(code))
		throw new Error(
			"PostgreSQL cannot store the NUL character (U+0000); nothing was written.",
			{ cause: error },
		);
	throw error;
}
