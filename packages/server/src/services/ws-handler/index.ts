/**
 * ws-handler — browser WebSocket message processing.
 *
 * Built as a factory so the handler closes over injected services. The
 * returned function is what `index.ts` wires into `ws.on("message", ...)`.
 *
 * WARNING: doc.activePage / doc.currentPage reflects the SERVER's active
 * page, which may differ from what the browser client is viewing
 * (multi-page workspace). Always use msg.pageIndex from the client when
 * targeting a specific page.
 */

import type { ConnectionCheckedSignal, WorkspaceCommand } from "@maket/shared";
import { localizedOf } from "@maket/shared";
import type WebSocket from "ws";
import { createCollectionCursors } from "../collection-cursor.js";
import { createCollections } from "../collections.js";
import { createDisplayedDocuments } from "../displayed-documents.js";
import { createPageComposition } from "../page-composition.js";
import {
	handleDeleteAsset,
	handleMoveAssetCategory,
	handleUpdateAssetCategory,
} from "./asset-commands.js";
import { handleCharteSave } from "./charte-commands.js";
import {
	handleCollectionBindPage,
	handleCollectionClearPage,
	handleCollectionCursorSet,
	handleCollectionDelete,
	handleCollectionSave,
} from "./collection-commands.js";
import {
	handleAddPage,
	handleAddPlacedElement,
	handleCreateDocument,
	handleRemovePage,
	handleRemovePlacedElement,
	handleSetCanvasFormat,
	handleSetPlacedElementBox,
} from "./composition-commands.js";
import type {
	WorkspaceCommandHandler,
	WsHandlerContext,
	WsHandlerDeps,
} from "./context.js";
import {
	handleDeleteDocument,
	handleDuplicateDocument,
	handleLoadDocument,
	handleLoadLinkedDocument,
	handleLockDocument,
	handleMoveCategory,
	handlePinDocument,
	handleRenameDocument,
	handleUpdateMeta,
} from "./document-commands.js";
import { handleStatePatch } from "./state-commands.js";
import {
	handleDeleteStructuredWorkspace,
	handleRenameStructuredWorkspace,
	handleStructuredCollectionQuery,
} from "./structured-workspace-commands.js";
import {
	handleOpenOnboarding,
	handleTextEdit,
	handleWorkspaceUpdate,
} from "./text-commands.js";

export type { WorkspaceCommandHandler, WsHandlerDeps } from "./context.js";

export function createWsHandler(deps: WsHandlerDeps): WorkspaceCommandHandler {
	const {
		assets,
		bus,
		documentRenderer,
		documentStateMutations,
		documentStates,
		documents,
		itemWindows,
		pending,
		settings,
		store,
		structuredWorkspaces,
		wsRegistry,
	} = deps;
	const collections =
		deps.collections ?? createCollections({ bus, documents, store });
	const collectionCursors =
		deps.collectionCursors ??
		createCollectionCursors({ bus, documents, store });
	const pageComposition =
		deps.pageComposition ??
		createPageComposition({
			assets,
			bus,
			documentRenderer,
			documents,
			store,
		});
	const displayedDocuments =
		deps.displayedDocuments ?? createDisplayedDocuments({ bus });
	const ctx: WsHandlerContext = {
		assets,
		bus,
		collections,
		collectionCursors,
		displayedDocuments,
		documentRenderer,
		documentStateMutations,
		documentStates,
		documents,
		itemWindows,
		pending,
		settings,
		store,
		structuredWorkspaces,
		wsRegistry,
		pageComposition,
		activity: deps.activity,
		wsDoc: async (msg) =>
			msg.docName ? await documents.resolveOrLoad(msg.docName) : null,
		broadcastState: async (d) => {
			if (!d) return;
			await bus.emit("document:saved", { docName: d.name });
		},
	};

	return async (msg, ws) => await dispatchWorkspaceCommand(ctx, msg, ws);
}

/** `work`, holding the library until it settles. */
function held(ctx: WsHandlerContext, work: Promise<void>): Promise<void> {
	return ctx.activity ? ctx.activity.track(work) : work;
}

/** The only commands a reader may send: opening a document by its name or
 * by the identifier of a reading link. */
const READER_COMMANDS: ReadonlySet<WorkspaceCommand["type"]> = new Set([
	"load_document",
	"load_linked_document",
]);

async function dispatchWorkspaceCommand(
	ctx: WsHandlerContext,
	msg: WorkspaceCommand,
	ws: WebSocket,
): Promise<void> {
	if (ctx.wsRegistry.isViewer(ws) && !READER_COMMANDS.has(msg.type)) return;
	switch (msg.type) {
		case "load_document":
			// biome-ignore lint/complexity/noVoid: the load answers its errors as a toast and may wait for a remote item source
			void held(ctx, handleLoadDocument(ctx, msg, ws));
			break;
		case "load_linked_document":
			// biome-ignore lint/complexity/noVoid: the load answers its errors as a toast and may wait for a remote item source
			void held(ctx, handleLoadLinkedDocument(ctx, msg, ws));
			break;
		case "annotation_create":
			await handleAnnotationCreate(ctx, msg, ws);
			break;
		case "annotation_remove":
			await handleAnnotationRemove(ctx, msg);
			break;
		case "annotation_edit":
			await handleAnnotationEdit(ctx, msg, ws);
			break;
		case "workspace_update":
			handleWorkspaceUpdate(ctx, msg);
			break;
		case "settings_set":
			await ctx.settings.patch(msg.settings);
			break;
		case "connection_check":
			ws.send(
				JSON.stringify({
					type: "connection_checked",
					requestId: msg.requestId,
				} satisfies ConnectionCheckedSignal),
			);
			break;
		case "update_meta":
			await handleUpdateMeta(ctx, msg);
			break;
		case "move_category":
			await handleMoveCategory(ctx, msg);
			break;
		case "charte_save":
			await handleCharteSave(ctx, msg);
			break;
		case "collection_save":
			await handleCollectionSave(ctx, msg);
			break;
		case "collection_delete":
			await handleCollectionDelete(ctx, msg);
			break;
		case "collection_bind_page":
			await handleCollectionBindPage(ctx, msg);
			break;
		case "collection_clear_page":
			await handleCollectionClearPage(ctx, msg);
			break;
		case "collection_cursor_set":
			await handleCollectionCursorSet(ctx, msg);
			break;
		case "delete_asset":
			await handleDeleteAsset(ctx, msg);
			break;
		case "update_asset_category":
			await handleUpdateAssetCategory(ctx, msg);
			break;
		case "move_asset_category":
			await handleMoveAssetCategory(ctx, msg);
			break;
		case "delete_document":
			await handleDeleteDocument(ctx, msg);
			break;
		case "rename_document":
			await handleRenameDocument(ctx, msg);
			break;
		case "rename_structured_workspace":
			await handleRenameStructuredWorkspace(ctx, msg);
			break;
		case "delete_structured_workspace":
			await handleDeleteStructuredWorkspace(ctx, msg);
			break;
		case "structured_collection_query":
			// biome-ignore lint/complexity/noVoid: the query answers its errors as a toast and may wait for a remote item source
			void held(ctx, handleStructuredCollectionQuery(ctx, msg));
			break;
		case "duplicate_document":
			await handleDuplicateDocument(ctx, msg);
			break;
		case "lock_document":
			await handleLockDocument(ctx, msg);
			break;
		case "pin_document":
			await handlePinDocument(ctx, msg);
			break;
		case "open_onboarding":
			await handleOpenOnboarding(ctx, msg, ws);
			break;
		case "text_edit":
			await handleTextEdit(ctx, msg);
			break;
		case "document_create":
			await handleCreateDocument(ctx, msg);
			break;
		case "page_add":
			await handleAddPage(ctx, msg, ws);
			break;
		case "page_remove":
			await handleRemovePage(ctx, msg, ws);
			break;
		case "canvas_format_set":
			await handleSetCanvasFormat(ctx, msg);
			break;
		case "element_add":
			await handleAddPlacedElement(ctx, msg, ws);
			break;
		case "element_box_set":
			await handleSetPlacedElementBox(ctx, msg);
			break;
		case "element_remove":
			await handleRemovePlacedElement(ctx, msg);
			break;
		case "state_patch":
			await handleStatePatch(ctx, msg, ws);
			break;
	}
}

async function handleAnnotationCreate(
	ctx: WsHandlerContext,
	msg: Extract<WorkspaceCommand, { type: "annotation_create" }>,
	ws: WebSocket,
): Promise<void> {
	try {
		await ctx.pending.create(msg.annotation);
		ws.send(
			JSON.stringify({
				type: "annotation_create_result",
				requestId: msg.requestId,
				ok: true,
			}),
		);
		await ctx.bus.emit("toast", {
			key: "toast_message_sent",
			level: "success",
		});
	} catch (error) {
		ws.send(
			JSON.stringify({
				type: "annotation_create_result",
				requestId: msg.requestId,
				ok: false,
				message: localizedOf(error) ?? { key: "msg_annotation_not_saved" },
			}),
		);
	}
}

async function handleAnnotationRemove(
	ctx: WsHandlerContext,
	msg: Extract<WorkspaceCommand, { type: "annotation_remove" }>,
): Promise<void> {
	const { matched } = await ctx.pending.ack([msg.id]);
	if (matched.length > 0)
		await ctx.bus.emit("toast", {
			key: "toast_message_deleted",
			level: "info",
		});
}

async function handleAnnotationEdit(
	ctx: WsHandlerContext,
	msg: Extract<WorkspaceCommand, { type: "annotation_edit" }>,
	ws: WebSocket,
): Promise<void> {
	try {
		await ctx.pending.edit(msg.id, msg.text);
		ws.send(
			JSON.stringify({
				type: "annotation_edit_result",
				requestId: msg.requestId,
				ok: true,
			}),
		);
		await ctx.bus.emit("toast", {
			key: "toast_message_edited",
			level: "success",
		});
	} catch (error) {
		ws.send(
			JSON.stringify({
				type: "annotation_edit_result",
				requestId: msg.requestId,
				ok: false,
				message: localizedOf(error) ?? { key: "msg_annotation_not_saved" },
			}),
		);
	}
}
