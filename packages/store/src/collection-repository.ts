import type { Collection } from "@maket/shared";

export interface CollectionRepository {
	saveCollection(c: Collection): void;
	loadAllCollections(): Collection[];
	loadCollection(name: string): Collection | null;
	deleteCollection(name: string): boolean;
}
