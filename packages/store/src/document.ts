import crypto from "node:crypto";
import {
	type CollectionReference,
	type JsonFormsTemplate,
	normalizeCategoryPath,
	type StructuredWorkspacePageProvenance,
} from "@maket/shared";

export interface Margins {
	top: number;
	right: number;
	bottom: number;
	left: number;
}

export interface Canvas {
	format: string;
	orientation: string;
	w: number;
	h: number;
	bg: string;
	/**
	 * Safe-zone insets in mm. When set, the layout verdict reports `tight`
	 * for blocks that cross into any margin band, and the client draws
	 * dashed guides at the inset edges. When absent, only overflow (canvas
	 * edge crossings) is reported.
	 */
	margins?: Margins;
}

export interface DocMeta {
	/** Opt-in fluid browser reading; authored canvas and print dimensions stay unchanged. */
	responsive?: boolean;
	designNotes?: string;
	teamNotes?: string;
	rating?: number;
	charte?: string;
	session?: string;
	/** When true, MCP mutation tools refuse to edit the document. */
	locked?: boolean;
	// Email fields — present when category === "email"
	emailTo?: string;
	emailCc?: string;
	emailBcc?: string;
	emailSubject?: string;
	emailAttachments?: string[]; // doc IDs to attach as PDFs
	emailDraftId?: string; // Gmail draft ID after gmail_draft
	emailDraftUrl?: string; // Deep link to review & send the draft in Gmail
	emailDraftRole?: "body" | "attachment"; // How this doc was included in the last draft
	/** Set on a template document Maket wrote for a Structured Workspace
	 * definition; Maket deletes it once no definition references it. */
	structuredWorkspaceGenerated?: boolean;
	/** Set on a template document Maket wrote from HTML the agent gave inline
	 * for a Structured Workspace definition; Maket deletes it once no
	 * definition references it. */
	structuredWorkspaceInline?: boolean;
	structuredWorkspace?:
		| {
				role: "template";
				workspaceId: string;
				templateRoles: Array<{
					role: "collection" | "compact" | "detail";
					collectionId: string;
					bindingId?: string;
				}>;
				/** The category the document had before the Workspace took it;
				 * restored when the Workspace releases it. */
				previousCategory?: string;
		  }
		| {
				role: "collection";
				workspaceId: string;
				collectionId: string;
		  }
		| {
				role: "item";
				workspaceId: string;
				collectionId: string;
				itemId: string;
				bindingId: string;
				sourceReadOnly?: boolean;
				sourceRevision?: string;
		  };
}

export interface Page {
	id: string;
	name?: string;
	elements: unknown[];
	html?: string;
	jsonForms?: JsonFormsTemplate;
	canvas?: Partial<Canvas>;
	collection?: CollectionReference;
	provenance?: StructuredWorkspacePageProvenance;
	/** Set on rendered pages only, never stored: this page is page `index`
	 * (0-based) of the `count` pages its authored page `sourcePageId` flows
	 * onto. */
	flow?: { sourcePageId: string; index: number; count: number };
}

export type PageInit = Page | Omit<Page, "id">;

export type DocumentDataModel = "static" | "collection" | "state";

export interface Document {
	id: string;
	name: string;
	category: string;
	dataModel: DocumentDataModel;
	canvas: Canvas;
	meta: DocMeta;
	pages: Page[];
	activePage: number;
	nextId: number;
	/** When the document was pinned to the top of document lists; null when unpinned. */
	pinnedAt: string | null;
	// Runtime-only presentation state. User annotations are persisted separately.
	_displayed?: boolean;
}

export interface DocumentInit {
	id?: string;
	name: string;
	category?: string;
	dataModel?: DocumentDataModel;
	canvas: Canvas;
	meta?: DocMeta;
	pages?: PageInit[];
	elements?: unknown[];
	activePage?: number;
	nextId?: number;
	pinnedAt?: string | null;
}

function pageWithIdentity(page: PageInit): Page {
	return {
		...page,
		id: "id" in page && page.id ? page.id : crypto.randomUUID(),
	};
}

/** Factory — produces a plain Document with sane defaults. */
export function createDocument(init: DocumentInit): Document {
	const pages = (
		init.pages || [{ name: "Page 1", elements: init.elements || [] }]
	).map(pageWithIdentity);
	return {
		id: init.id || crypto.randomUUID(),
		name: init.name,
		category: normalizeCategoryPath(init.category),
		dataModel:
			init.dataModel ??
			(pages.some((page) => page.collection) ? "collection" : "static"),
		canvas: init.canvas,
		meta: init.meta || {},
		pages,
		activePage: init.activePage || 0,
		nextId: init.nextId || 1,
		pinnedAt: init.pinnedAt ?? null,
	};
}
