import type { AnnotationRepository } from "./annotation-repository.js";
import type { AssetRepository } from "./asset-repository.js";
import type { CharteRepository } from "./charte-repository.js";
import type { CollectionCursorRepository } from "./collection-cursor-repository.js";
import type { CollectionRepository } from "./collection-repository.js";
import type { DocumentRepository } from "./document-repository.js";
import type { DocumentStateRepository } from "./document-state-repository.js";
import type { StructuredWorkspaceRepository } from "./structured-workspace-repository.js";

/**
 * The persistent storage of one Maket workspace. An adapter may refuse, with
 * an explicit error, a value its database cannot hold (for PostgreSQL, the NUL
 * character in a text or an item value); it never truncates nor alters it.
 */
export interface Store
	extends DocumentRepository,
		CharteRepository,
		CollectionRepository,
		CollectionCursorRepository,
		DocumentStateRepository,
		StructuredWorkspaceRepository,
		AssetRepository,
		AnnotationRepository {
	/**
	 * Run `operation` all or nothing: its writes commit together when it
	 * resolves and roll back when it rejects. No other call sees a state it
	 * has not committed, and no write of another call enters it; the calls
	 * made from the operation while it is open belong to it. The operation
	 * awaits nothing started outside it that calls the Store: an adapter may
	 * hold that work until the end of the operation.
	 */
	transaction<T>(operation: () => Promise<T>): Promise<T>;
	close(): Promise<void>;
}

type MustBeTrue<T extends true> = T;

/** Compiles only while every member of the Store answers a promise. */
export type StoreAnswersPromises = MustBeTrue<
	{
		[K in keyof Store]: Store[K] extends (...args: never[]) => Promise<unknown>
			? true
			: false;
	}[keyof Store]
>;
