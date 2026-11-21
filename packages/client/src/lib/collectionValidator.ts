import {
	type CitedSchemas,
	type Collection,
	type CollectionSchema,
	type CollectionTemplateIssue,
	citedSchemasFrom,
	createCollectionValidator,
} from "@maket/shared";

/** The collection checks of this window's library. */
export const collectionValidator = createCollectionValidator();

/** The schemas `schema` cites among the collections of this window's
 * library; the last listed one wins for an `$id` that several carry. */
export function citedSchemasIn(
	collections: readonly Collection[],
	schema: CollectionSchema,
): CitedSchemas {
	return citedSchemasFrom(
		schema,
		(id) =>
			collections.findLast((collection) => collection.schema.$id === id)
				?.schema,
	);
}

/** The issues of `collection` in this window's library; a refused citation
 * comes as an issue of its schema, with the refusal's text. */
export function collectionIssues(
	collection: Collection,
	collections: readonly Collection[],
): CollectionTemplateIssue[] {
	try {
		return collectionValidator.validateCollection(
			collection,
			citedSchemasIn(collections, collection.schema),
		);
	} catch (error) {
		return [
			{
				code: "invalidSchema",
				message: error instanceof Error ? error.message : String(error),
			},
		];
	}
}
