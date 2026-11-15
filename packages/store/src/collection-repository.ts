import type { Collection } from "@maket/shared";

export interface CollectionRepository {
	saveCollection(c: Collection): Promise<void>;
	loadAllCollections(): Promise<Collection[]>;
	loadCollection(name: string): Promise<Collection | null>;
	deleteCollection(name: string): Promise<boolean>;
}
