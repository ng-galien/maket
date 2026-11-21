import type { CitedSchemas, Collection, CollectionSchema } from "@maket/shared";

/** A collection schema found by its `$id`, with the name of its collection. */
export interface CollectionSchemaEntry {
	name: string;
	schema: CollectionSchema;
}

export interface SaveCollectionOptions {
	/** Schemas a collection may cite besides those of the library, by `$id`;
	 * they win over the library's for the same `$id`. */
	citedSchemas?: CitedSchemas;
}

export interface CollectionRepository {
	/** Save a collection, checked with the schemas it cites in its library
	 * (and in `options.citedSchemas`). */
	saveCollection(c: Collection, options?: SaveCollectionOptions): Promise<void>;
	loadAllCollections(): Promise<Collection[]>;
	loadCollection(name: string): Promise<Collection | null>;
	/** The collection of the library whose schema has this `$id`: the last
	 * saved one when several have it (latest updated_at, then greatest name). */
	loadCollectionSchema(id: string): Promise<CollectionSchemaEntry | null>;
	deleteCollection(name: string): Promise<boolean>;
}
