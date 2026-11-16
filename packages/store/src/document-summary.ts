import { normalizeCategoryPath } from "@maket/shared";
import type { Document, DocumentDataModel } from "./document.js";

/** A document as document lists show it, read without the content of its pages. */
export interface DocumentSummary {
	id: string;
	name: string;
	category: string;
	dataModel: DocumentDataModel;
	format?: string;
	orientation?: string;
	rating?: number;
	charte?: string;
	locked: boolean;
	emailDraftUrl?: string;
	emailDraftRole?: "body" | "attachment";
	pinnedAt: string | null;
	/** Last save, in the format of `listTimestamps`; absent for a document
	 * that is not stored. */
	updatedAt?: string;
	/** Pages of the document; a document stored without page has one. */
	pageCount: number;
	/** Pages bound to each collection, by collection name. */
	collectionBindings: Array<{ name: string; pageCount: number }>;
}

export interface DocumentSummaryOptions {
	/** Include the template and collection documents of Structured
	 * Workspaces. Item documents are never listed. */
	withStructuredWorkspaceDocuments?: boolean;
}

/** The values an adapter reads for one summary, before normalization. */
export interface DocumentSummaryInit {
	id: string;
	name: string;
	category?: string | null;
	dataModel?: DocumentDataModel | null;
	format?: unknown;
	orientation?: unknown;
	rating?: unknown;
	charte?: unknown;
	locked?: unknown;
	emailDraftUrl?: unknown;
	emailDraftRole?: unknown;
	pinnedAt?: string | null;
	updatedAt?: string;
	/** Page count of each collection name, `null` for unbound pages. */
	pages: Array<{ collection: string | null; count: number }>;
}

/** Normalize a summary the way the full load of the document would. */
export function createDocumentSummary(
	init: DocumentSummaryInit,
): DocumentSummary {
	const pageCount = init.pages.reduce((total, group) => total + group.count, 0);
	return {
		id: init.id,
		name: init.name,
		category: normalizeCategoryPath(init.category || "general"),
		dataModel: init.dataModel || "static",
		format: present(init.format) as string | undefined,
		orientation: present(init.orientation) as string | undefined,
		rating: present(init.rating) as number | undefined,
		charte: present(init.charte) as string | undefined,
		locked: init.locked === true,
		emailDraftUrl: present(init.emailDraftUrl) as string | undefined,
		emailDraftRole: present(init.emailDraftRole) as
			| DocumentSummary["emailDraftRole"]
			| undefined,
		pinnedAt: init.pinnedAt ?? null,
		updatedAt: init.updatedAt,
		pageCount: Math.max(1, pageCount),
		collectionBindings: init.pages
			.filter((group): group is { collection: string; count: number } =>
				Boolean(group.collection),
			)
			.map((group) => ({ name: group.collection, pageCount: group.count }))
			.sort((a, b) => a.name.localeCompare(b.name)),
	};
}

/** The summary of a document held in full. */
export function summarizeDocument(
	document: Document,
	updatedAt: string | undefined,
): DocumentSummary {
	const pages = new Map<string | null, number>();
	for (const page of document.pages) {
		const collection = page.collection?.name || null;
		pages.set(collection, (pages.get(collection) ?? 0) + 1);
	}
	return createDocumentSummary({
		id: document.id,
		name: document.name,
		category: document.category,
		dataModel: document.dataModel,
		format: document.canvas?.format,
		orientation: document.canvas?.orientation,
		rating: document.meta?.rating,
		charte: document.meta?.charte,
		locked: document.meta?.locked,
		emailDraftUrl: document.meta?.emailDraftUrl,
		emailDraftRole: document.meta?.emailDraftRole,
		pinnedAt: document.pinnedAt,
		updatedAt,
		pages: [...pages].map(([collection, count]) => ({ collection, count })),
	});
}

/** Whether a document whose `meta.structuredWorkspace` has this JSON type
 * (SQLite json_type, PostgreSQL json_typeof) belongs to a Structured
 * Workspace: the ownership is an object. */
export function ownedByStructuredWorkspace(jsonType: string | null): boolean {
	return jsonType === "object";
}

function present(value: unknown): unknown {
	return value === null ? undefined : value;
}
