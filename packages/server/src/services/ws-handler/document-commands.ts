/**
 * Document workspace command handlers.
 */

import {
	type LinkedDocumentMissingSignal,
	normalizeCategoryPath,
	type WorkspaceCommand,
	type WorkspaceStateSignal,
} from "@maket/shared";
import { createDocument, type Document } from "@maket/store";
import type WebSocket from "ws";
import { refuse } from "../documents.js";
import {
	canUpdateDocumentMetadata,
	documentDuplicationBlockMessage,
} from "../structured-workspace-policy.js";
import type { WsHandlerContext } from "./context.js";

export async function handleLoadDocument(
	ctx: WsHandlerContext,
	msg: Extract<WorkspaceCommand, { type: "load_document" }>,
	ws: WebSocket,
): Promise<void> {
	try {
		if (msg.structuredWorkspace)
			await ctx.structuredWorkspaces.prepareItem(
				msg.structuredWorkspace.workspaceId,
				msg.name,
			);
		const requestedIndex = (await ctx.documents.resolveOrLoad(msg.name))?.meta
			.structuredWorkspace;
		if (
			requestedIndex?.role === "collection" &&
			msg.structuredWorkspace?.workspaceId === requestedIndex.workspaceId
		) {
			const current = await ctx.itemWindows.current(
				requestedIndex.workspaceId,
				requestedIndex.collectionId,
			);
			const preparedIndex =
				current.items.length === 0 &&
				(await ctx.itemWindows.prepare?.(
					requestedIndex.workspaceId,
					requestedIndex.collectionId,
					current.query,
				));
			if (preparedIndex) {
				await ctx.itemWindows.query(
					requestedIndex.workspaceId,
					requestedIndex.collectionId,
					current.query,
				);
			}
		}
		let requested = await openedItemDocument(ctx, msg);
		if (!requested) requested = await ctx.documents.resolveOrLoad(msg.name);
		if (!requested) return;
		const owner = requested.meta.structuredWorkspace;
		if (owner) {
			if (msg.structuredWorkspace?.workspaceId !== owner.workspaceId) {
				await ctx.bus.emit("toast", {
					key: "toast_detail",
					params: {
						detail: `Document "${requested.name}" must be opened from its Workspace tree.`,
					},
					level: "info",
				});
				return;
			}
			const workspace = await ctx.structuredWorkspaces.get(owner.workspaceId);
			if (
				owner.role !== "template" &&
				workspace?.integrity.status !== "ready"
			) {
				await ctx.bus.emit("toast", {
					key: "toast_detail",
					params: {
						detail: `Workspace "${workspace?.name ?? owner.workspaceId}" is incomplete; projections cannot be opened.`,
					},
					level: "info",
				});
				return;
			}
		}
		const structuredWorkspace =
			owner?.role === "collection"
				? {
						workspaceId: owner.workspaceId,
						collectionId: owner.collectionId,
					}
				: undefined;
		ctx.wsRegistry.watch(ws, requested.name);
		await ctx.documents.hold(requested.name, async (held) => {
			if (held) await sendOpenedState(ctx, ws, held, structuredWorkspace);
		});
	} catch (error) {
		await ctx.bus.emit("toast", {
			key: "toast_detail",
			params: {
				detail: error instanceof Error ? error.message : String(error),
			},
			level: "error",
		});
		return;
	}
}

// The opening state assembles one wire snapshot from domain-owned services.
// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
async function sendOpenedState(
	ctx: WsHandlerContext,
	ws: WebSocket,
	document: Document,
	structuredWorkspace:
		| { workspaceId: string; collectionId: string }
		| undefined,
): Promise<void> {
	const state: WorkspaceStateSignal = {
		type: "state",
		doc: ctx.documents.lightView(
			await ctx.documentRenderer.render(document, { structuredWorkspace }),
		),
		documentState: await ctx.documentRenderer.stateView(document),
		docList: await ctx.documents.list({
			includeWorkspaceDocuments: ctx.wsRegistry.isViewer(ws),
		}),
		collections: await ctx.collections.loadAll(),
		...(structuredWorkspace
			? {
					structuredWindows: [
						await ctx.itemWindows.current(
							structuredWorkspace.workspaceId,
							structuredWorkspace.collectionId,
						),
					],
				}
			: {}),
		collectionCursors: await ctx.collectionCursors.snapshot(),
		annotations: await ctx.pending.all(),
		charteCss: await ctx.documents.charteCss(document),
		addToWorkspace: true,
		focus: true,
	};
	ws.send(JSON.stringify(state));
}

/** Open the document a reading link names by its identifier, as
 * `load_document` opens it by its name; answer `linked_document_missing` to
 * the asking reader when no document bears the identifier. */
export async function handleLoadLinkedDocument(
	ctx: WsHandlerContext,
	msg: Extract<WorkspaceCommand, { type: "load_linked_document" }>,
	ws: WebSocket,
): Promise<void> {
	const document = await ctx.documents.resolveById(msg.documentId);
	if (!document) {
		const missing: LinkedDocumentMissingSignal = {
			type: "linked_document_missing",
			documentId: msg.documentId,
		};
		ws.send(JSON.stringify(missing));
		return;
	}
	await handleLoadDocument(
		ctx,
		{
			type: "load_document",
			name: document.name,
			...(msg.structuredWorkspace
				? { structuredWorkspace: msg.structuredWorkspace }
				: {}),
		},
		ws,
	);
}

/** An item document opened from its Workspace: created on first open, its
 * state mirror refreshed from the item source before rendering. */
async function openedItemDocument(
	ctx: WsHandlerContext,
	msg: Extract<WorkspaceCommand, { type: "load_document" }>,
): Promise<Document | null> {
	const workspaceId = msg.structuredWorkspace?.workspaceId;
	if (!workspaceId) return null;
	try {
		return await ctx.structuredWorkspaces.openItem(workspaceId, msg.name);
	} catch (error) {
		await ctx.bus.emit("toast", {
			key: "toast_detail",
			params: {
				detail: error instanceof Error ? error.message : String(error),
			},
			level: "error",
		});
		return null;
	}
}

export async function handleUpdateMeta(
	ctx: WsHandlerContext,
	msg: Extract<WorkspaceCommand, { type: "update_meta" }>,
): Promise<void> {
	if (!msg.docName) return;
	const outcome = await ctx.documents.change(msg.docName, (d) => {
		if (
			!canUpdateDocumentMetadata(d, {
				responsive: msg.responsive,
				designNotes: msg.designNotes,
				teamNotes: msg.teamNotes,
				rating: msg.rating,
				charte: msg.charte,
				category: msg.category,
			})
		)
			return refuse("owned");
		if (d.meta?.locked === true) return refuse("locked");
		if (!d.meta) d.meta = {};
		if (msg.responsive !== undefined) d.meta.responsive = msg.responsive;
		if (msg.designNotes !== undefined) d.meta.designNotes = msg.designNotes;
		if (msg.teamNotes !== undefined) d.meta.teamNotes = msg.teamNotes;
		if (msg.rating !== undefined)
			d.meta.rating = Math.max(0, Math.min(5, Number(msg.rating) || 0));
		if (msg.charte !== undefined) d.meta.charte = msg.charte || undefined;
		if (msg.category !== undefined)
			d.category = normalizeCategoryPath(msg.category);
	});
	if (outcome.ok) {
		await ctx.bus.emit("meta:updated", { docName: outcome.document.name });
		return;
	}
	if (outcome.missing) return;
	const doc = msg.docName;
	await ctx.bus.emit(
		"toast",
		outcome.message === "owned"
			? {
					key: "toast_detail",
					params: { detail: `Document "${doc}" belongs to a Workspace.` },
					level: "info",
				}
			: {
					key: "toast_document_locked_meta",
					params: { doc },
					level: "info",
				},
	);
}

export async function handleMoveCategory(
	ctx: WsHandlerContext,
	msg: Extract<WorkspaceCommand, { type: "move_category" }>,
): Promise<void> {
	const source = normalizeCategoryPath(msg.source);
	const destination = normalizeCategoryPath(msg.destination);
	if (!source || source === destination) return;
	if (destination.startsWith(`${source}/`)) {
		await ctx.bus.emit("toast", {
			key: "toast_category_cycle",
			level: "error",
		});
		return;
	}

	const result = await ctx.documents.moveCategory(source, destination);
	if (result.lockedDocName) {
		await ctx.bus.emit("toast", {
			key: "toast_category_locked_document",
			params: { doc: result.lockedDocName },
			level: "info",
		});
		return;
	}
	if (result.ownedDocName) {
		await ctx.bus.emit("toast", {
			key: "toast_detail",
			params: {
				detail: `Document "${result.ownedDocName}" belongs to a Workspace.`,
			},
			level: "info",
		});
		return;
	}
	const snapshotDoc = result.moved[0];
	if (!snapshotDoc) return;
	await ctx.bus.emit("meta:updated", { docName: snapshotDoc });
	await ctx.bus.emit("toast", {
		key: "toast_category_moved",
		params: { source, destination },
		level: "success",
	});
}

export async function handleDeleteDocument(
	ctx: WsHandlerContext,
	msg: Extract<WorkspaceCommand, { type: "delete_document" }>,
): Promise<void> {
	const name = msg.name;
	const d = await ctx.documents.resolveOrLoad(name ?? "");
	if (!name || !d) return;
	if (
		!d.meta.structuredWorkspace &&
		(await ctx.store.countDocuments({ withoutItemDocuments: true })) <= 1
	)
		return;
	if (d.meta?.locked === true) {
		await ctx.bus.emit("toast", {
			key: "toast_document_locked_delete",
			params: { doc: name },
			level: "info",
		});
		return;
	}
	const deleted = await ctx.documents.delete(name, { refuseLocked: true });
	if (deleted === "locked") {
		await ctx.bus.emit("toast", {
			key: "toast_document_locked_delete",
			params: { doc: name },
			level: "info",
		});
		return;
	}
	if (!deleted) {
		await ctx.bus.emit("toast", {
			key: "toast_structured_workspace_document_delete",
			params: { doc: name },
			level: "info",
		});
		return;
	}
	await ctx.bus.emit("document:deleted", { docName: name });
}

export async function handleRenameDocument(
	ctx: WsHandlerContext,
	msg: Extract<WorkspaceCommand, { type: "rename_document" }>,
): Promise<void> {
	const { name, newName } = msg;
	if (!name || !newName || name === newName) return;
	const d = await ctx.documents.resolveOrLoad(name);
	if (!d) return;
	if (d.meta.structuredWorkspace) {
		await ctx.bus.emit("toast", {
			key: "toast_detail",
			params: { detail: `Document "${d.name}" belongs to a Workspace.` },
			level: "info",
		});
		return;
	}
	if (d.meta?.locked === true) {
		await ctx.bus.emit("toast", {
			key: "toast_document_locked_rename",
			params: { doc: name },
			level: "info",
		});
		return;
	}
	if (await ctx.documents.nameTaken(newName)) {
		await ctx.bus.emit("toast", {
			key: "toast_document_name_taken",
			params: { name: newName },
			level: "error",
		});
		return;
	}
	const renamed = await ctx.documents.rename(name, newName, {
		refuseLocked: true,
	});
	if (renamed === "locked") {
		await ctx.bus.emit("toast", {
			key: "toast_document_locked_rename",
			params: { doc: name },
			level: "info",
		});
		return;
	}
	if (renamed === "missing") return;
	await ctx.bus.emit("document:renamed", { oldName: name, docName: newName });
	await ctx.bus.emit("toast", {
		key: "toast_document_renamed",
		params: { from: name, to: newName },
		level: "success",
	});
}

export async function handleDuplicateDocument(
	ctx: WsHandlerContext,
	msg: Extract<WorkspaceCommand, { type: "duplicate_document" }>,
): Promise<void> {
	const { name, newName } = msg;
	if (!name || !newName) return;
	const src = await ctx.documents.resolveOrLoad(name);
	if (!src) return;
	const blocked = documentDuplicationBlockMessage(src);
	if (blocked) {
		await ctx.bus.emit("toast", {
			key: "toast_document_duplicate_blocked",
			params: { doc: name },
			level: "error",
		});
		return;
	}
	if (await ctx.documents.nameTaken(newName)) {
		await ctx.bus.emit("toast", {
			key: "toast_document_name_taken",
			params: { name: newName },
			level: "error",
		});
		return;
	}
	const cloneData = structuredClone({
		name: newName,
		category: src.category,
		canvas: src.canvas,
		meta: src.meta,
		pages: src.pages,
		activePage: src.activePage,
		nextId: src.nextId,
	});
	if (cloneData.meta) cloneData.meta.locked = false;
	const clone = await ctx.documents.create(createDocument(cloneData));
	await ctx.bus.emit("document:created", { docName: clone.name });
	await ctx.bus.emit("toast", {
		key: "toast_document_cloned",
		params: { doc: name, clone: clone.name },
		level: "success",
	});
}

export async function handleLockDocument(
	ctx: WsHandlerContext,
	msg: Extract<WorkspaceCommand, { type: "lock_document" }>,
): Promise<void> {
	const { name, locked } = msg;
	if (!name) return;
	const outcome = await ctx.documents.change(name, (document) => {
		if (!document.meta) document.meta = {};
		document.meta.locked = locked === true;
	});
	if (!outcome.ok) return;
	const d = outcome.document;
	await ctx.bus.emit("meta:updated", { docName: d.name });
	await ctx.bus.emit("toast", {
		key: locked ? "toast_document_locked" : "toast_document_unlocked",
		params: { doc: d.name },
		level: "info",
	});
}

export async function handlePinDocument(
	ctx: WsHandlerContext,
	msg: Extract<WorkspaceCommand, { type: "pin_document" }>,
): Promise<void> {
	const d = await ctx.documents.resolveOrLoad(msg.name);
	if (
		!d ||
		(d.meta.structuredWorkspace && d.meta.structuredWorkspace.role !== "item")
	)
		return;
	const wasPinned = Boolean(d.pinnedAt);
	const pinned = msg.pinned === true;
	if (wasPinned === pinned) return;
	const updated = pinned
		? await ctx.documents.pin(d.name)
		: await ctx.documents.unpin(d.name);
	if (!updated) return;
	await ctx.bus.emit("document:pinned", {
		docName: updated.name,
		pinnedAt: updated.pinnedAt,
	});
}
