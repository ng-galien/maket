import type { CollectionValidator } from "@maket/shared";
import type { Document } from "@maket/store";
import type { CollectionRenderOptions } from "../lib/collection-render.js";
import { renderCollectionDocument } from "../lib/collection-render.js";
import type { Collections } from "./collections.js";

export interface CollectionRenderer {
	render(doc: Document, options?: CollectionRenderOptions): Promise<Document>;
}

export interface CollectionRendererDeps {
	collections: Pick<Collections, "referencedBy">;
	/** The validator of the library; a new one when absent (tests). */
	collectionValidator?: CollectionValidator;
}

export function createCollectionRenderer(
	deps: CollectionRendererDeps,
): CollectionRenderer {
	return {
		async render(doc, options) {
			const referenced = await deps.collections.referencedBy([doc]);
			return renderCollectionDocument(
				doc,
				new Map(referenced.map((collection) => [collection.name, collection])),
				options,
				deps.collectionValidator,
			);
		},
	};
}
