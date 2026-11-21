/**
 * Shared context for workspace command handlers.
 */

import type { WorkspaceCommand } from "@maket/shared";
import type { Document, Store } from "@maket/store";
import type WebSocket from "ws";
import type { Activity } from "../activity.js";
import type { Annotations } from "../annotations.js";
import type { AssetsService } from "../assets.js";
import type { Bus } from "../bus.js";
import type { CollectionCursors } from "../collection-cursor.js";
import type { Collections } from "../collections.js";
import type { DisplayedDocuments } from "../displayed-documents.js";
import type { DocumentRenderer } from "../document-renderer.js";
import type { DocumentStateMutations } from "../document-state-mutations.js";
import type { DocumentStates } from "../document-states.js";
import type { Documents } from "../documents.js";
import type { ItemWindows } from "../item-windows.js";
import type { PageComposition } from "../page-composition.js";
import type { SettingsService } from "../settings.js";
import type { StructuredWorkspaces } from "../structured-workspaces.js";
import type { WsRegistry } from "../ws-registry.js";

export type WorkspaceCommandHandler = (
	msg: WorkspaceCommand,
	ws: WebSocket,
) => Promise<void>;

export interface WsHandlerDeps {
	assets: AssetsService;
	bus: Bus;
	collections?: Collections;
	collectionCursors?: CollectionCursors;
	displayedDocuments?: DisplayedDocuments;
	documentRenderer: DocumentRenderer;
	documentStateMutations: DocumentStateMutations;
	documentStates: DocumentStates;
	documents: Documents;
	itemWindows: Pick<ItemWindows, "current" | "query"> &
		Partial<Pick<ItemWindows, "prepare">>;
	pending: Annotations;
	settings: SettingsService;
	store: Store;
	structuredWorkspaces: StructuredWorkspaces;
	wsRegistry: WsRegistry;
	pageComposition?: PageComposition;
	/** Holds the library while a command started without waiting runs. */
	activity?: Activity;
}

export interface WsHandlerContext
	extends Omit<
		WsHandlerDeps,
		| "collections"
		| "collectionCursors"
		| "pageComposition"
		| "displayedDocuments"
	> {
	collections: Collections;
	displayedDocuments: DisplayedDocuments;
	collectionCursors: CollectionCursors;
	pageComposition: PageComposition;
	broadcastState(d: Document | null): Promise<void>;
	wsDoc(msg: { docName?: string }): Promise<Document | null>;
}

export const log = (...a: unknown[]) =>
	process.stderr.write(`${a.map(String).join(" ")}\n`);

export function isPlainObject(v: unknown): v is Record<string, unknown> {
	return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function isStringArray(v: unknown): v is string[] {
	return Array.isArray(v) && v.every((s) => typeof s === "string");
}
