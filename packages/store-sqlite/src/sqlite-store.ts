import { AsyncLocalStorage } from "node:async_hooks";
import { DatabaseSync } from "node:sqlite";
import {
	type CollectionValidator,
	createCollectionValidator,
} from "@maket/shared";
import type { Store } from "@maket/store";
import { createAnnotationRepository } from "./annotation-repository.js";
import { createAssetRepository } from "./asset-repository.js";
import { createCharteRepository } from "./charte-repository.js";
import { createCollectionCursorRepository } from "./collection-cursor-repository.js";
import { createCollectionRepository } from "./collection-repository.js";
import { createDocumentRepository } from "./document-repository.js";
import { createDocumentStateRepository } from "./document-state-repository.js";
import { initializeSQLiteSchema } from "./schema.js";
import { createStructuredWorkspaceRepository } from "./structured-workspace-repository.js";
import type { Synchronous } from "./synchronous.js";

type Repositories = Synchronous<Omit<Store, "transaction" | "close">>;

/** The transaction a call belongs to; `open` turns false when it ends. */
interface TransactionToken {
	open: boolean;
}

/**
 * One holder at a time on the single SQLite connection, in arrival order.
 * A free lock is taken at once, without a timer or a task queue, so a call
 * made while no transaction is open completes in microtasks.
 */
interface ConnectionLock {
	/** Null when taken at once, else the promise of the turn. */
	acquire(): Promise<void> | null;
	release(): void;
}

function createConnectionLock(): ConnectionLock {
	let held = false;
	const waiting: Array<() => void> = [];
	return {
		acquire() {
			if (!held) {
				held = true;
				return null;
			}
			return new Promise((resolve) => waiting.push(resolve));
		},
		release() {
			const next = waiting.shift();
			if (next) next();
			else held = false;
		},
	};
}

// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
// Store composition intentionally assembles every focused SQLite repository.
export interface SQLiteStoreOptions {
	/** The collection validator of the library; a new one by default. */
	collectionValidator?: CollectionValidator;
}

// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
// Store composition intentionally assembles every focused SQLite repository.
export function createSQLiteStore(
	dbPath: string,
	options: SQLiteStoreOptions = {},
): Store {
	const validator = options.collectionValidator ?? createCollectionValidator();
	const db = new DatabaseSync(dbPath);
	db.exec("PRAGMA journal_mode = WAL;");
	db.exec("PRAGMA foreign_keys = ON;");
	initializeSQLiteSchema(db);

	const repositories: Repositories = {
		...createDocumentRepository(db),
		...createCharteRepository(db),
		...createCollectionRepository(db, validator),
		...createCollectionCursorRepository(db),
		...createDocumentStateRepository(db),
		...createStructuredWorkspaceRepository(db),
		...createAssetRepository(db),
		...createAnnotationRepository(db),
	};
	const lock = createConnectionLock();
	const transactions = new AsyncLocalStorage<TransactionToken>();

	const insideOpenTransaction = () => transactions.getStore()?.open === true;

	function exclusive<T>(run: () => T): Promise<T> {
		if (insideOpenTransaction()) return settle(run);
		const turn = lock.acquire();
		if (turn === null) return releaseAfter(run);
		return turn.then(() => releaseAfter(run));
	}

	function releaseAfter<T>(run: () => T): Promise<T> {
		try {
			return settle(run);
		} finally {
			lock.release();
		}
	}

	async function runTransaction<T>(operation: () => Promise<T>): Promise<T> {
		const token: TransactionToken = { open: true };
		db.exec("SAVEPOINT maket_store");
		try {
			const result = await transactions.run(token, operation);
			db.exec("RELEASE maket_store");
			return result;
		} catch (error) {
			db.exec("ROLLBACK TO maket_store; RELEASE maket_store");
			throw error;
		} finally {
			token.open = false;
		}
	}

	const store = {} as Store;
	for (const [name, method] of Object.entries(repositories)) {
		(store as unknown as Record<string, unknown>)[name] = (
			...args: unknown[]
		) =>
			exclusive(() =>
				(method as (...values: unknown[]) => unknown).apply(repositories, args),
			);
	}
	store.transaction = async <T>(operation: () => Promise<T>): Promise<T> => {
		if (insideOpenTransaction()) return runTransaction(operation);
		const turn = lock.acquire();
		if (turn !== null) await turn;
		try {
			return await runTransaction(operation);
		} finally {
			lock.release();
		}
	};
	store.close = () => exclusive(() => db.close());
	return store;
}

function settle<T>(run: () => T): Promise<T> {
	try {
		return Promise.resolve(run());
	} catch (error) {
		return Promise.reject(error);
	}
}
