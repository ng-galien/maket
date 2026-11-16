// ============================================================
// TYPES — server-side domain interfaces. Static format tables and the
// canvas-dims helper live in @maket/shared so the client doesn't
// duplicate them.
// ============================================================

import type { Canvas, Document, DocumentDataModel } from "@maket/store";

export {
	type Collection,
	type CollectionReference,
	computeCanvasDims,
	FORMATS,
	type PendingMessage,
	SCREEN_FORMATS,
} from "@maket/shared";

/**
 * Canvas migration: pre-margins docs persisted a uniform `textMargin: number`.
 * Mutates `canvas` in place to convert legacy `textMargin: N` to
 * `margins: {top:N, right:N, bottom:N, left:N}` and drop the legacy field.
 * No-op on canvases that already use the new shape or have no margins set.
 */
export function normalizeCanvas(canvas: Canvas): Canvas {
	const legacy = (canvas as { textMargin?: number }).textMargin;
	if (legacy != null && !canvas.margins) {
		canvas.margins = {
			top: legacy,
			right: legacy,
			bottom: legacy,
			left: legacy,
		};
	}
	delete (canvas as { textMargin?: number }).textMargin;
	return canvas;
}

/** Keep the non-state data model aligned with page collection bindings. */
export function normalizeDocumentDataModel(doc: Document): Document {
	if (
		doc.dataModel === "state" ||
		doc.meta.structuredWorkspace?.role === "collection"
	)
		return doc;
	doc.dataModel = doc.pages.some((page) => page.collection)
		? "collection"
		: "static";
	return doc;
}

export interface DocSummary {
	id: string;
	name: string;
	category: string;
	dataModel: DocumentDataModel;
	format: string;
	orientation: string;
	rating: number;
	pageCount: number;
	charte?: string;
	collectionBindings: Array<{ name: string; pageCount: number }>;
	locked?: boolean;
	/** ISO-ish timestamp ("2026-04-20 14:59:27") of the last save — used by the
	 * client to render a relative "N min ago" label. */
	updatedAt?: string;
	/** Primary colour of the associated charte (first colour token if
	 * `primary` is missing), returned so the UI can render a tiny dot without
	 * a second round-trip. Omitted when the doc has no charte. */
	charteColor?: string;
	/** Gmail deep link to the draft this doc is part of — surfaced in the
	 * sidebar + workspace label when present. */
	emailDraftUrl?: string;
	emailDraftRole?: "body" | "attachment";
	/** Pin timestamp; present only on pinned documents. */
	pinnedAt?: string;
}
