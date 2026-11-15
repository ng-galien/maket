/**
 * Collection-related workspace command handlers.
 */

import {
	type Collection,
	isCollectionCursorMode,
	localizedOf,
	type WorkspaceCommand,
} from "@maket/shared";
import type { WsHandlerContext } from "./context.js";
import { isPlainObject } from "./context.js";

export async function handleCollectionSave(
	ctx: WsHandlerContext,
	msg: Extract<WorkspaceCommand, { type: "collection_save" }>,
): Promise<void> {
	if (!isPlainObject(msg.collection)) {
		await ctx.bus.emit("toast", {
			key: "toast_collection_payload_invalid",
			level: "error",
		});
		return;
	}
	try {
		await ctx.collections.save(msg.collection as unknown as Collection);
	} catch (error) {
		await emitFailure(ctx, error);
	}
}

export async function handleCollectionDelete(
	ctx: WsHandlerContext,
	msg: Extract<WorkspaceCommand, { type: "collection_delete" }>,
): Promise<void> {
	if (!msg.name) return;
	try {
		await ctx.collections.delete(msg.name);
	} catch (error) {
		await emitFailure(ctx, error);
	}
}

export async function handleCollectionBindPage(
	ctx: WsHandlerContext,
	msg: Extract<WorkspaceCommand, { type: "collection_bind_page" }>,
): Promise<void> {
	try {
		const doc = await ctx.collections.bindPage(
			msg.docName,
			msg.pageIndex,
			msg.collectionName,
		);
		await ctx.broadcastState(doc);
	} catch (error) {
		await emitFailure(ctx, error);
	}
}

export async function handleCollectionClearPage(
	ctx: WsHandlerContext,
	msg: Extract<WorkspaceCommand, { type: "collection_clear_page" }>,
): Promise<void> {
	try {
		const doc = await ctx.collections.clearPageBinding(
			msg.docName,
			msg.pageIndex,
		);
		await ctx.broadcastState(doc);
	} catch (error) {
		await emitFailure(ctx, error);
	}
}

export async function handleCollectionCursorSet(
	ctx: WsHandlerContext,
	msg: Extract<WorkspaceCommand, { type: "collection_cursor_set" }>,
): Promise<void> {
	if (msg.mode !== undefined && !isCollectionCursorMode(msg.mode)) return;
	try {
		await ctx.collectionCursors.set(msg.docName, msg.pageIndex, {
			mode: msg.mode,
			memberId: msg.memberId,
		});
	} catch (error) {
		await emitFailure(ctx, error);
	}
}

/** Prefer the identifier the browser can translate; the raw sentence is the
 *  fallback for failures that do not carry one yet. */
async function emitFailure(
	ctx: WsHandlerContext,
	error: unknown,
): Promise<void> {
	const localized = localizedOf(error);
	if (localized) {
		await ctx.bus.emit("toast", {
			key: localized.key,
			params: localized.params,
			level: "error",
		});
		return;
	}
	await ctx.bus.emit("toast", {
		key: "toast_detail",
		params: { detail: error instanceof Error ? error.message : String(error) },
		level: "error",
	});
}
