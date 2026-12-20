/**
 * page-composition — owner of document, page, canvas and page-element
 * mutations shared by the WS commands and the MCP tools.
 *
 * Every mutation resolves its target, applies the shared guards (locked
 * document, template-controlled page, generated continuation page),
 * persists, and emits on the bus. Propagation to browsers stays in the bus
 * listeners of `server-events.ts`.
 *
 * Placed elements are ordinary page HTML: a child of the page root
 * (`data-id="page"`) with a stable `data-id` and an inline
 * `position:absolute` box in millimetres. The frame
 * and the image are empty decorations and carry the existing
 * `data-maket-layout="ignore"` so that a text laid over them passes the
 * layout check.
 */

import crypto from "node:crypto";
import {
	BLANK_PAGE_HTML,
	clampPlacedBox,
	type PlacedBox,
	type PlacedElementKind,
	placedBoxFits,
	placedBoxFromStyle,
	placedCompositionFormat,
	placedContainer,
	styleWithPlacedBox,
	validateDocumentStatePageTemplate,
} from "@maket/shared";
import type { Store } from "@maket/store";
import {
	type Canvas,
	createDocument,
	type DocMeta,
	type Document,
	type Page,
} from "@maket/store";
import { parseHTML } from "linkedom";
import { stripActiveHtml } from "../lib/strip-active-html.js";
import type { AssetsService } from "./assets.js";
import type { Bus } from "./bus.js";
import type { DocumentRenderer } from "./document-renderer.js";
import { type Documents, refuse as refuseChange } from "./documents.js";
import { flowSourcePageId, isFlowContinuation } from "./page-flow.js";
import {
	lockedDocumentMessage,
	templateControlledPageMessage,
} from "./structured-workspace-policy.js";

export const LAYOUT_IGNORE_ATTRIBUTE = "data-maket-layout";
export const LAYOUT_IGNORE_VALUE = "ignore";

export type CompositionRefusalCode =
	| "not_found"
	| "name_taken"
	| "locked"
	| "template_controlled"
	| "continuation_page"
	| "auto_format"
	| "invalid"
	| "element_not_found"
	| "not_placed"
	| "layout_ignored"
	| "asset_missing";

export interface CompositionRefusal {
	code: CompositionRefusalCode;
	message: string;
}

export type CompositionResult<T> =
	| { ok: true; value: T }
	| { ok: false; refusal: CompositionRefusal };

export interface NewDocument {
	name: string;
	category?: string;
	canvas: Canvas;
	meta?: DocMeta;
	/** HTML of the first page; the page has no HTML when omitted. */
	firstPageHtml?: string;
}

export interface NewPage {
	name: string;
	html?: string;
	jsonForms?: Page["jsonForms"];
}

export interface PlacedElementSpec {
	kind: PlacedElementKind;
	box: PlacedBox;
	/** Library image file name, required for `kind: "image"`. */
	asset?: string;
	/** Initial content of `kind: "text"`. */
	text?: string;
}

export interface PageComposition {
	/** Creates, persists and announces a document; refuses a taken name. */
	createDocument(input: NewDocument): Promise<CompositionResult<Document>>;
	/** Appends a page at the end of a writable document. */
	appendPage(docName: string, input: NewPage): Promise<CompositionResult<Page>>;
	removePage(docName: string, pageId: string): Promise<CompositionResult<Page>>;
	/** Replaces the canvas of a writable document. */
	setCanvas(
		docName: string,
		canvas: Canvas,
	): Promise<CompositionResult<Document>>;
	/** Places a new element on a page and returns its `data-id`. */
	addElement(
		docName: string,
		pageIndex: number,
		spec: PlacedElementSpec,
	): Promise<CompositionResult<string>>;
	/** Moves or resizes a placed element. */
	setElementBox(
		docName: string,
		pageIndex: number,
		elementId: string,
		box: PlacedBox,
	): Promise<CompositionResult<void>>;
	/** Removes a placed element. */
	removeElement(
		docName: string,
		pageIndex: number,
		elementId: string,
	): Promise<CompositionResult<void>>;
	/** Replaces the inner HTML of an element (in-place text editing). */
	editElementHtml(
		docName: string,
		pageIndex: number,
		elementId: string,
		html: string,
	): Promise<CompositionResult<void>>;
}

export interface PageCompositionDeps {
	assets: Pick<AssetsService, "exists">;
	bus: Bus;
	documentRenderer: Pick<DocumentRenderer, "render">;
	documents: Documents;
	store: Store;
}

const FRAME_STYLE =
	"box-sizing:border-box;margin:0;padding:0;border:0.5mm solid #334155";
const IMAGE_STYLE =
	"box-sizing:border-box;margin:0;padding:0;display:block;object-fit:cover";
const TEXT_STYLE =
	"box-sizing:border-box;margin:0;padding:1mm;font-size:12pt;line-height:1.3;color:var(--charte-color-text,var(--charte-color-ink,#1f2937))";

type DomElement = {
	getAttribute(name: string): string | null;
	setAttribute(name: string, value: string): void;
	remove(): void;
	replaceChildren(...nodes: unknown[]): void;
	parentNode: unknown;
	innerHTML: string;
};

type DomBody = {
	innerHTML: string;
	children: ArrayLike<unknown>;
	getAttribute(name: string): string | null;
	querySelectorAll(selector: string): Iterable<DomElement>;
	insertAdjacentHTML(position: "beforeend", html: string): void;
};

function refuse<T>(
	code: CompositionRefusalCode,
	message: string,
): CompositionResult<T> {
	return { ok: false, refusal: { code, message } };
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function escapeHtml(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/"/g, "&quot;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;");
}

/** Ordinary HTML of a placed element: `data-id` first, then its inline box;
 * the frame and the image are empty decorations exempt from layout checks. */
function placedElementHtml(
	id: string,
	spec: PlacedElementSpec,
	box: PlacedBox,
): string {
	const base =
		spec.kind === "frame"
			? FRAME_STYLE
			: spec.kind === "image"
				? IMAGE_STYLE
				: TEXT_STYLE;
	const style = escapeHtml(
		styleWithPlacedBox(`position:absolute;${base}`, box),
	);
	const decoration = `data-noedit="" ${LAYOUT_IGNORE_ATTRIBUTE}="${LAYOUT_IGNORE_VALUE}"`;
	if (spec.kind === "text")
		return `<div data-id="${id}" style="${style}">${escapeHtml(spec.text?.trim() || "Text")}</div>`;
	if (spec.kind === "image")
		return `<img data-id="${id}" ${decoration} src="/assets/${escapeHtml(encodeURIComponent(spec.asset ?? ""))}" alt="" style="${style}">`;
	return `<div data-id="${id}" ${decoration} style="${style}"></div>`;
}

function findById(body: DomBody, id: string): DomElement | null {
	for (const element of body.querySelectorAll("[data-id]")) {
		if (element.getAttribute("data-id") === id) return element;
	}
	return null;
}

function newElementId(body: DomBody, kind: PlacedElementKind): string {
	for (;;) {
		const id = `${kind}-${crypto.randomUUID().replace(/-/g, "").slice(0, 8)}`;
		if (!findById(body, id)) return id;
	}
}

async function writableDocument(
	deps: PageCompositionDeps,
	docName: string,
): Promise<CompositionResult<Document>> {
	const doc = await deps.documents.resolveOrLoad(docName);
	if (!doc) return refuse("not_found", `Document "${docName}" not found`);
	const locked = lockedDocumentMessage(doc);
	if (locked) return refuse("locked", locked);
	return { ok: true, value: doc };
}

/** The authored page behind a page index of the rendered document, which
 * differs when a state list flows onto continuation pages; null for a
 * continuation page. */
async function authoredPageIndex(
	deps: PageCompositionDeps,
	doc: Document,
	shownIndex: number,
): Promise<number | null> {
	if (doc.dataModel !== "state") return shownIndex;
	const shown = (await deps.documentRenderer.render(doc)).pages;
	if (shown.length === doc.pages.length) return shownIndex;
	const shownPage = shown[shownIndex];
	if (!shownPage) return shownIndex;
	if (isFlowContinuation(shownPage)) return null;
	const sourceId = flowSourcePageId(shownPage);
	const index = doc.pages.findIndex((page) => page.id === sourceId);
	return index >= 0 ? index : shownIndex;
}

/** A writable authored page of `docName`: not locked, not a generated
 * continuation, not controlled by a Workspace template. */
async function writablePage(
	deps: PageCompositionDeps,
	docName: string,
	shownIndex: number,
	requireHtml: boolean,
): Promise<CompositionResult<{ doc: Document; page: Page }>> {
	const writable = await writableDocument(deps, docName);
	if (!writable.ok) return writable;
	const doc = writable.value;
	const index = await authoredPageIndex(deps, doc, shownIndex);
	if (index === null)
		return refuse(
			"continuation_page",
			`Page ${shownIndex + 1} of "${doc.name}" is a generated continuation page.`,
		);
	const page = doc.pages[index];
	if (!page)
		return refuse(
			"not_found",
			`Page ${shownIndex + 1} of "${doc.name}" not found`,
		);
	if (requireHtml && !page.html)
		return refuse(
			"element_not_found",
			`Page ${shownIndex + 1} of "${doc.name}" has no HTML`,
		);
	const controlled = templateControlledPageMessage(doc, page);
	if (controlled) return refuse("template_controlled", controlled);
	return { ok: true, value: { doc, page } };
}

/** Run `decide` in the queue of `docName` on the current document, once
 * it is found writable; a refusal leaves the document unwritten. A failed
 * validation or write is refused as `invalid` unless `failures` is
 * "throw". */
async function changeWritable<T>(
	deps: PageCompositionDeps,
	docName: string | Pick<Document, "id" | "name">,
	decide: (doc: Document) => CompositionResult<T>,
	failures: "invalid" | "throw" = "invalid",
): Promise<CompositionResult<{ value: T; doc: Document }>> {
	const held: { refusal?: CompositionRefusal } = {};
	const hold = (refusal: CompositionRefusal) => {
		held.refusal = refusal;
		return refuseChange(refusal.message);
	};
	try {
		const outcome = await deps.documents.change<{ decided: T }>(
			typeof docName === "string" ? docName : { id: docName.id },
			(doc) => {
				const locked = lockedDocumentMessage(doc);
				if (locked) return hold({ code: "locked", message: locked });
				const decided = decide(doc);
				return decided.ok ? { decided: decided.value } : hold(decided.refusal);
			},
		);
		if (outcome.ok)
			return {
				ok: true,
				value: { value: outcome.value.decided, doc: outcome.document },
			};
		if (outcome.missing)
			return refuse(
				"not_found",
				`Document "${typeof docName === "string" ? docName : docName.name}" not found`,
			);
		return {
			ok: false,
			refusal: held.refusal ?? { code: "invalid", message: outcome.message },
		};
	} catch (error) {
		if (failures === "throw") throw error;
		return refuse("invalid", errorMessage(error));
	}
}

// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
// The single write path of page HTML: guard, DOM change, sanitizing,
// validation, persistence and bus notification are owned here on purpose.
/** Resolves a writable authored page, then, in the queue of its document,
 * finds it again on the current document, lets `mutate` change its DOM,
 * strips active markup, validates, persists and announces the result. */
async function mutatePage<T>(
	deps: PageCompositionDeps,
	target: { docName: string; pageIndex: number; requireHtml?: boolean },
	mutate: (body: DomBody, doc: Document) => CompositionResult<T>,
): Promise<CompositionResult<T>> {
	const requireHtml = target.requireHtml === true;
	const resolved = await writablePage(
		deps,
		target.docName,
		target.pageIndex,
		requireHtml,
	);
	if (!resolved.ok) return resolved;
	const pageId = resolved.value.page.id;
	const shown = target.pageIndex + 1;
	const written = await changeWritable<T>(deps, resolved.value.doc, (doc) => {
		const page = doc.pages.find((candidate) => candidate.id === pageId);
		if (!page)
			return refuse("not_found", `Page ${shown} of "${doc.name}" not found`);
		if (requireHtml && !page.html)
			return refuse(
				"element_not_found",
				`Page ${shown} of "${doc.name}" has no HTML`,
			);
		const controlled = templateControlledPageMessage(doc, page);
		if (controlled) return refuse("template_controlled", controlled);
		const { document: dom } = parseHTML(
			`<html><body>${page.html ?? ""}</body></html>`,
		);
		const body = dom.body as unknown as DomBody;
		const result = mutate(body, doc);
		if (!result.ok) return result;
		const nextHtml = stripActiveHtml(body.innerHTML);
		if (doc.dataModel === "state") {
			try {
				validateDocumentStatePageTemplate({ ...page, html: nextHtml });
			} catch (error) {
				return refuse("invalid", errorMessage(error));
			}
		}
		page.html = nextHtml;
		return result;
	});
	if (!written.ok) return written;
	await deps.bus.emit("document:saved", { docName: written.value.doc.name });
	return { ok: true, value: written.value.value };
}

function placedElement(
	body: DomBody,
	elementId: string,
): CompositionResult<DomElement> {
	const element = findById(body, elementId);
	if (!element)
		return refuse("element_not_found", `Element "${elementId}" not found`);
	if (
		element.parentNode !== placedContainer(body) ||
		!placedBoxFromStyle(element.getAttribute("style"))
	)
		return refuse(
			"not_placed",
			`Element "${elementId}" is not a placed element (child of the page root, position:absolute, left/top/width/height in mm).`,
		);
	return { ok: true, value: element };
}

/** Refuses an AUTO document or a box outside the page. */
function placementFits(doc: Document, box: PlacedBox): CompositionResult<void> {
	if (!placedCompositionFormat(doc.canvas.format))
		return refuse(
			"auto_format",
			`Document "${doc.name}" uses the AUTO format; choose a fixed format before placing elements.`,
		);
	if (!placedBoxFits(box, doc.canvas.w, doc.canvas.h))
		return refuse(
			"invalid",
			`Box ${JSON.stringify(box)} does not fit the ${doc.canvas.w}x${doc.canvas.h}mm page.`,
		);
	return { ok: true, value: undefined };
}

// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
// Document creation coordinates the document factory, the registry,
// persistence and the post-commit bus notifications.
async function createDocumentIn(
	deps: PageCompositionDeps,
	input: NewDocument,
): Promise<CompositionResult<Document>> {
	if (await deps.documents.nameTaken(input.name))
		return refuse("name_taken", `Document "${input.name}" already exists`);
	const doc = createDocument({
		name: input.name,
		category: input.category || "general",
		canvas: input.canvas,
		meta: input.meta,
		...(input.firstPageHtml === undefined
			? {}
			: {
					pages: [{ name: "Page 1", elements: [], html: input.firstPageHtml }],
				}),
	});
	try {
		await deps.documents.create(doc);
	} catch (error) {
		if (await deps.documents.nameTaken(input.name))
			return refuse("name_taken", `Document "${input.name}" already exists`);
		throw error;
	}
	await deps.bus.emit("document:created", { docName: doc.name });
	await deps.bus.emit("toast", {
		key: "toast_document_created",
		params: {
			doc: doc.name,
			format: doc.canvas.format,
			orientation: doc.canvas.orientation,
		},
		level: "success",
	});
	return { ok: true, value: doc };
}

async function appendPageTo(
	deps: PageCompositionDeps,
	docName: string,
	input: NewPage,
): Promise<CompositionResult<Page>> {
	const written = await changeWritable<Page>(deps, docName, (doc) => {
		const owner = doc.meta.structuredWorkspace;
		const page: Page = {
			id: crypto.randomUUID(),
			name: input.name,
			elements: [],
			html: input.html,
			jsonForms: input.jsonForms,
			provenance: owner
				? { kind: "instance", workspaceId: owner.workspaceId }
				: undefined,
		};
		try {
			if (doc.dataModel === "state") validateDocumentStatePageTemplate(page);
		} catch (error) {
			return refuse("invalid", errorMessage(error));
		}
		doc.pages.push(page);
		doc.activePage = doc.pages.length - 1;
		return { ok: true, value: page };
	});
	if (!written.ok) return written;
	await deps.bus.emit("document:loaded", { docName: written.value.doc.name });
	return { ok: true, value: written.value.value };
}

async function removePageFrom(
	deps: PageCompositionDeps,
	docName: string,
	pageId: string,
): Promise<CompositionResult<Page>> {
	const written = await changeWritable(
		deps,
		docName,
		(doc): CompositionResult<Page> => {
			const index = doc.pages.findIndex((page) => page.id === pageId);
			const page = doc.pages[index];
			if (!page) return refuse("not_found", "Page not found");
			if (doc.pages.length <= 1)
				return refuse("invalid", "Cannot remove the last page");
			const nextPage = doc.pages[index + 1] ?? doc.pages[index - 1];
			if (!nextPage) return refuse("invalid", "Cannot remove the last page");
			const controlled = templateControlledPageMessage(doc, page);
			if (controlled) return refuse("template_controlled", controlled);
			doc.pages.splice(index, 1);
			doc.activePage = Math.min(index, doc.pages.length - 1);
			return { ok: true, value: nextPage };
		},
	);
	if (!written.ok) return written;
	await deps.bus.emit("document:loaded", { docName: written.value.doc.name });
	return { ok: true, value: written.value.value };
}

async function setCanvasOf(
	deps: PageCompositionDeps,
	docName: string,
	canvas: Canvas,
): Promise<CompositionResult<Document>> {
	const written = await changeWritable(
		deps,
		docName,
		(doc): CompositionResult<Document> => {
			doc.canvas = canvas;
			return { ok: true, value: doc };
		},
		"throw",
	);
	if (!written.ok) return written;
	await deps.bus.emit("canvas:changed", { docName: written.value.doc.name });
	return { ok: true, value: written.value.doc };
}

async function addElementTo(
	deps: PageCompositionDeps,
	target: { docName: string; pageIndex: number },
	spec: PlacedElementSpec,
): Promise<CompositionResult<string>> {
	if (spec.kind === "image" && (!spec.asset || !deps.assets.exists(spec.asset)))
		return refuse(
			"asset_missing",
			`Image "${spec.asset ?? ""}" is not in the image library`,
		);
	return await mutatePage(deps, target, (body, doc) => {
		const fits = placementFits(doc, spec.box);
		if (!fits.ok) return fits;
		const box = clampPlacedBox(spec.box, doc.canvas.w, doc.canvas.h);
		const id = newElementId(body, spec.kind);
		if (body.children.length === 0)
			body.insertAdjacentHTML("beforeend", BLANK_PAGE_HTML);
		placedContainer(body).insertAdjacentHTML(
			"beforeend",
			placedElementHtml(id, spec, box),
		);
		return { ok: true, value: id };
	});
}

async function setElementBoxOn(
	deps: PageCompositionDeps,
	target: { docName: string; pageIndex: number },
	elementId: string,
	box: PlacedBox,
): Promise<CompositionResult<void>> {
	return await mutatePage(deps, target, (body, doc) => {
		const fits = placementFits(doc, box);
		if (!fits.ok) return fits;
		const placed = placedElement(body, elementId);
		if (!placed.ok) return placed;
		const element = placed.value;
		element.setAttribute(
			"style",
			styleWithPlacedBox(
				element.getAttribute("style") ?? "",
				clampPlacedBox(box, doc.canvas.w, doc.canvas.h),
			),
		);
		return { ok: true, value: undefined };
	});
}

async function removeElementFrom(
	deps: PageCompositionDeps,
	target: { docName: string; pageIndex: number },
	elementId: string,
): Promise<CompositionResult<void>> {
	return await mutatePage(deps, target, (body) => {
		const placed = placedElement(body, elementId);
		if (!placed.ok) return placed;
		placed.value.remove();
		return { ok: true, value: undefined };
	});
}

async function editElementHtmlOn(
	deps: PageCompositionDeps,
	target: { docName: string; pageIndex: number },
	elementId: string,
	html: string,
): Promise<CompositionResult<void>> {
	return await mutatePage(deps, { ...target, requireHtml: true }, (body) => {
		const element = findById(body, elementId);
		if (!element)
			return refuse("element_not_found", `Element "${elementId}" not found`);
		if (element.getAttribute(LAYOUT_IGNORE_ATTRIBUTE) === LAYOUT_IGNORE_VALUE)
			return refuse(
				"layout_ignored",
				`Content cannot be changed while ${LAYOUT_IGNORE_ATTRIBUTE}="${LAYOUT_IGNORE_VALUE}" is active.`,
			);
		const sanitized = html.replace(/<style[\s\S]*?<\/style>/gi, "");
		const fragment = parseHTML(`<html><body>${sanitized}</body></html>`)
			.document.body;
		element.replaceChildren(...fragment.childNodes);
		return { ok: true, value: undefined };
	});
}

export function createPageComposition(
	deps: PageCompositionDeps,
): PageComposition {
	return {
		createDocument: async (input) => await createDocumentIn(deps, input),
		appendPage: async (docName, input) =>
			await appendPageTo(deps, docName, input),
		removePage: async (docName, pageId) =>
			await removePageFrom(deps, docName, pageId),
		setCanvas: async (docName, canvas) =>
			await setCanvasOf(deps, docName, canvas),
		addElement: async (docName, pageIndex, spec) =>
			await addElementTo(deps, { docName, pageIndex }, spec),
		setElementBox: async (docName, pageIndex, elementId, box) =>
			await setElementBoxOn(deps, { docName, pageIndex }, elementId, box),
		removeElement: async (docName, pageIndex, elementId) =>
			await removeElementFrom(deps, { docName, pageIndex }, elementId),
		editElementHtml: async (docName, pageIndex, elementId, html) =>
			await editElementHtmlOn(deps, { docName, pageIndex }, elementId, html),
	};
}
