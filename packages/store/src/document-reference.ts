import { normalizeCategoryPath } from "@maket/shared";
import type { DocMeta, DocumentDataModel } from "./document.js";

/** The Structured Workspace that owns a document, as its meta records it. */
export type DocumentOwner = NonNullable<DocMeta["structuredWorkspace"]>;

/** A document as searches across documents read it: its row without the
 * content of any page. */
export interface DocumentReference {
	id: string;
	name: string;
	category: string;
	dataModel: DocumentDataModel;
	locked: boolean;
	/** The owning Structured Workspace, or null. */
	owner: DocumentOwner | null;
	/** `meta.structuredWorkspaceGenerated`. */
	generated: boolean;
	/** `meta.structuredWorkspaceInline`. */
	inline: boolean;
}

/** The values an adapter reads for one reference, before normalization. */
export interface DocumentReferenceInit {
	id: string;
	name: string;
	category?: string | null;
	dataModel?: DocumentDataModel | null;
	locked?: unknown;
	owner?: unknown;
	generated?: unknown;
	inline?: unknown;
}

/** Normalize a reference the way the full load of the document would. */
export function createDocumentReference(
	init: DocumentReferenceInit,
): DocumentReference {
	return {
		id: init.id,
		name: init.name,
		category: normalizeCategoryPath(init.category || "general"),
		dataModel: init.dataModel || "static",
		locked: init.locked === true,
		owner: ownerOf(init.owner),
		generated: init.generated === true,
		inline: init.inline === true,
	};
}

function ownerOf(value: unknown): DocumentOwner | null {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as DocumentOwner)
		: null;
}

/** Which documents of a Structured Workspace a search returns. */
export interface StructuredWorkspaceDocumentFilter {
	role?: DocumentOwner["role"];
	collectionId?: string;
}

/** A page bound to a collection, read without its content. */
export interface PageCollectionBinding {
	documentId: string;
	documentName: string;
	pageIndex: number;
	pageId: string;
	collection: string;
}

/** Where a page stands, read without its content. */
export interface PageLocation {
	documentName: string;
	pageIndex: number;
	collection: string | null;
}

/** A new category for a stored document. */
export interface DocumentCategoryMove {
	name: string;
	category: string;
}
