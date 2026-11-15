/**
 * Hand composition handlers: document creation, page addition, canvas
 * format, and placed elements. Each handler checks the message shape and
 * delegates to the page composition service; a refusal becomes a toast and
 * a state broadcast that restores the browser's view.
 */

import {
	BLANK_PAGE_HTML,
	computeCanvasDims,
	FORMATS,
	ORIENTATIONS,
	PLACED_ELEMENT_KINDS,
	type PlacedBox,
	placedCompositionFormat,
	type WorkspaceCommand,
} from "@maket/shared";
import type WebSocket from "ws";
import type { CompositionRefusal } from "../page-composition.js";
import type { WsHandlerContext } from "./context.js";
import { log } from "./context.js";

const BLANK_DOCUMENT_FORMAT = "A4";
const BLANK_DOCUMENT_ORIENTATION = "portrait";

function isPlacedBox(value: unknown): value is PlacedBox {
	if (typeof value !== "object" || value === null) return false;
	const box = value as Record<string, unknown>;
	return ["left", "top", "width", "height"].every(
		(key) => typeof box[key] === "number" && Number.isFinite(box[key]),
	);
}

async function refused(
	ctx: WsHandlerContext,
	command: string,
	docName: string,
	refusal: CompositionRefusal,
): Promise<void> {
	log(`[${command}] FAIL: ${refusal.message}`);
	if (refusal.code === "name_taken") {
		await ctx.bus.emit("toast", {
			key: "toast_document_name_taken",
			params: { name: docName },
			level: "error",
		});
		return;
	}
	await ctx.bus.emit("toast", {
		key:
			refusal.code === "locked"
				? "toast_document_locked_edit"
				: refusal.code === "template_controlled"
					? "toast_page_template_controlled"
					: "toast_page_edit_refused",
		params: { doc: docName },
		level: "error",
	});
	await ctx.broadcastState(await ctx.documents.resolveOrLoad(docName));
}

export async function handleCreateDocument(
	ctx: WsHandlerContext,
	msg: Extract<WorkspaceCommand, { type: "document_create" }>,
): Promise<void> {
	const name = typeof msg.name === "string" ? msg.name.trim() : "";
	if (!name) return;
	const { w, h } = computeCanvasDims(
		BLANK_DOCUMENT_FORMAT,
		BLANK_DOCUMENT_ORIENTATION,
	);
	const result = await ctx.pageComposition.createDocument({
		name,
		category: typeof msg.category === "string" ? msg.category : undefined,
		canvas: {
			format: BLANK_DOCUMENT_FORMAT,
			orientation: BLANK_DOCUMENT_ORIENTATION,
			w,
			h,
			bg: "#ffffff",
		},
		firstPageHtml: BLANK_PAGE_HTML,
	});
	if (!result.ok) await refused(ctx, "document_create", name, result.refusal);
}

export async function handleAddPage(
	ctx: WsHandlerContext,
	msg: Extract<WorkspaceCommand, { type: "page_add" }>,
	ws: WebSocket,
): Promise<void> {
	if (typeof msg.docName !== "string") return;
	const doc = await ctx.documents.resolveOrLoad(msg.docName);
	const result = await ctx.pageComposition.appendPage(msg.docName, {
		name: `Page ${(doc?.pages.length ?? 0) + 1}`,
		html: BLANK_PAGE_HTML,
	});
	if (!result.ok) await refused(ctx, "page_add", msg.docName, result.refusal);
	if (msg.requestId)
		ws.send(
			JSON.stringify({
				type: "page_change_result",
				requestId: msg.requestId,
				...(result.ok
					? { ok: true, pageId: result.value.id }
					: { ok: false, error: result.refusal.message }),
			}),
		);
}

export async function handleRemovePage(
	ctx: WsHandlerContext,
	msg: Extract<WorkspaceCommand, { type: "page_remove" }>,
	ws: WebSocket,
): Promise<void> {
	if (
		typeof msg.docName !== "string" ||
		typeof msg.pageId !== "string" ||
		typeof msg.requestId !== "string"
	)
		return;
	const result = await ctx.pageComposition.removePage(msg.docName, msg.pageId);
	if (!result.ok)
		await refused(ctx, "page_remove", msg.docName, result.refusal);
	ws.send(
		JSON.stringify({
			type: "page_change_result",
			requestId: msg.requestId,
			...(result.ok
				? { ok: true, pageId: result.value.id }
				: { ok: false, error: result.refusal.message }),
		}),
	);
}

export async function handleSetCanvasFormat(
	ctx: WsHandlerContext,
	msg: Extract<WorkspaceCommand, { type: "canvas_format_set" }>,
): Promise<void> {
	if (typeof msg.docName !== "string") return;
	const doc = await ctx.documents.resolveOrLoad(msg.docName);
	if (!doc) return;
	if (
		typeof msg.format !== "string" ||
		!Object.hasOwn(FORMATS, msg.format) ||
		!placedCompositionFormat(msg.format) ||
		!(ORIENTATIONS as readonly string[]).includes(msg.orientation)
	) {
		await refused(ctx, "canvas_format_set", msg.docName, {
			code: "invalid",
			message: `Format ${String(msg.format)} ${String(msg.orientation)} is not a fixed format`,
		});
		return;
	}
	const { w, h } = computeCanvasDims(msg.format, msg.orientation);
	const result = await ctx.pageComposition.setCanvas(msg.docName, {
		...doc.canvas,
		format: msg.format,
		orientation: msg.orientation,
		w,
		h,
	});
	if (!result.ok)
		await refused(ctx, "canvas_format_set", msg.docName, result.refusal);
}

export async function handleAddPlacedElement(
	ctx: WsHandlerContext,
	msg: Extract<WorkspaceCommand, { type: "element_add" }>,
	ws: WebSocket,
): Promise<void> {
	if (typeof msg.docName !== "string" || typeof msg.pageIndex !== "number")
		return;
	if (
		!(PLACED_ELEMENT_KINDS as readonly string[]).includes(msg.kind) ||
		!isPlacedBox(msg.box)
	) {
		const error = "element_add needs a known kind and a box in millimetres";
		await refused(ctx, "element_add", msg.docName, {
			code: "invalid",
			message: error,
		});
		if (typeof msg.requestId === "string")
			ws.send(
				JSON.stringify({
					type: "element_add_result",
					requestId: msg.requestId,
					ok: false,
					error,
				}),
			);
		return;
	}
	const result = await ctx.pageComposition.addElement(
		msg.docName,
		msg.pageIndex,
		{
			kind: msg.kind,
			box: msg.box,
			asset: typeof msg.asset === "string" ? msg.asset : undefined,
			text: typeof msg.text === "string" ? msg.text : undefined,
		},
	);
	if (!result.ok)
		await refused(ctx, "element_add", msg.docName, result.refusal);
	if (typeof msg.requestId === "string")
		ws.send(
			JSON.stringify({
				type: "element_add_result",
				requestId: msg.requestId,
				...(result.ok
					? { ok: true, elementId: result.value }
					: { ok: false, error: result.refusal.message }),
			}),
		);
}

export async function handleSetPlacedElementBox(
	ctx: WsHandlerContext,
	msg: Extract<WorkspaceCommand, { type: "element_box_set" }>,
): Promise<void> {
	if (
		typeof msg.docName !== "string" ||
		typeof msg.pageIndex !== "number" ||
		typeof msg.elementId !== "string"
	)
		return;
	if (!isPlacedBox(msg.box)) {
		await refused(ctx, "element_box_set", msg.docName, {
			code: "invalid",
			message: "element_box_set needs a box in millimetres",
		});
		return;
	}
	const result = await ctx.pageComposition.setElementBox(
		msg.docName,
		msg.pageIndex,
		msg.elementId,
		msg.box,
	);
	if (!result.ok)
		await refused(ctx, "element_box_set", msg.docName, result.refusal);
}

export async function handleRemovePlacedElement(
	ctx: WsHandlerContext,
	msg: Extract<WorkspaceCommand, { type: "element_remove" }>,
): Promise<void> {
	if (
		typeof msg.docName !== "string" ||
		typeof msg.pageIndex !== "number" ||
		typeof msg.elementId !== "string"
	)
		return;
	const result = await ctx.pageComposition.removeElement(
		msg.docName,
		msg.pageIndex,
		msg.elementId,
	);
	if (!result.ok)
		await refused(ctx, "element_remove", msg.docName, result.refusal);
}
