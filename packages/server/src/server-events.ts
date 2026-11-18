import { type StatePageProjection, stateRenderAttribute } from "@maket/shared";
import type { Document, Store } from "@maket/store";
import type { Annotations } from "./services/annotations.js";
import type { Bus } from "./services/bus.js";
import type { CollectionCursors } from "./services/collection-cursor.js";
import type { Collections } from "./services/collections.js";
import type { DocumentRenderer } from "./services/document-renderer.js";
import type { Documents } from "./services/documents.js";
import type { ItemWindows } from "./services/item-windows.js";
import type { MermaidDiagrams } from "./services/mermaid-diagrams.js";
import type { StructuredWorkspaces } from "./services/structured-workspaces.js";
import type { WsRegistry } from "./services/ws-registry.js";

export interface ServerEventDeps {
	bus: Bus;
	collections: Collections;
	collectionCursors: CollectionCursors;
	documents: Documents;
	documentRenderer: DocumentRenderer;
	itemWindows: Pick<ItemWindows, "current">;
	mermaidDiagrams: MermaidDiagrams;
	structuredWorkspaces: StructuredWorkspaces;
	wsRegistry: WsRegistry;
	pending: Annotations;
	store: Pick<
		Store,
		"listDocumentsByCharte" | "listStructuredWorkspaceDocuments"
	>;
}

type BroadcastDeps = Omit<
	ServerEventDeps,
	"bus" | "mermaidDiagrams" | "itemWindows" | "store"
> & {
	/** Page HTML last sent per document and page id. */
	sentPages: SentPages;
};

type SentPages = Map<string, Map<string, string | undefined>>;

// State broadcasts deliberately assemble one wire snapshot from domain-owned services.
// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
async function broadcastDoc(
	deps: BroadcastDeps,
	docName: string,
	addToWorkspace = false,
	focus = false,
): Promise<void> {
	const {
		collections,
		collectionCursors,
		documents,
		documentRenderer,
		wsRegistry,
		pending,
	} = deps;
	const doc = documents.resolve(docName);
	if (!doc) return;
	const rendered = await documentRenderer.render(doc);
	rememberSentPages(deps.sentPages, docName, rendered.pages);
	wsRegistry.broadcast({
		type: "state",
		doc: documents.lightView(rendered, doc.activePage),
		documentState: await documentRenderer.stateView(doc),
		docList: await documents.list(),
		collections: await collections.loadAll(),
		collectionCursors: await collectionCursors.snapshot(),
		annotations: await pending.all(),
		charteCss: await documents.charteCss(doc),
		addToWorkspace,
		focus,
	});
}

// Rename broadcasts use the same authoritative snapshot plus the old identity.
// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
async function broadcastRenamedDoc(
	deps: BroadcastDeps,
	oldName: string,
	docName: string,
): Promise<void> {
	const {
		collections,
		collectionCursors,
		documents,
		documentRenderer,
		structuredWorkspaces,
		wsRegistry,
		pending,
	} = deps;
	const doc = documents.resolve(docName);
	if (!doc) return;
	wsRegistry.broadcast({
		type: "doc_renamed",
		oldName,
		doc: documents.lightView(
			await documentRenderer.render(doc),
			doc.activePage,
		),
		documentState: await documentRenderer.stateView(doc),
		docList: await documents.list(),
		collections: await collections.loadAll(),
		structuredWorkspaces: await structuredWorkspaces.listViews(),
		collectionCursors: await collectionCursors.snapshot(),
		annotations: await pending.all(),
		charteCss: await documents.charteCss(doc),
	});
}

/** The pages of a state document a change touched, or the whole document
 * when its rendered page list changed shape. */
async function broadcastStatePages(
	deps: BroadcastDeps,
	docName: string,
	paths: string[],
): Promise<void> {
	const { documents, documentRenderer, wsRegistry } = deps;
	const doc = documents.resolve(docName);
	if (doc?.dataModel !== "state") return;
	const documentState = await documentRenderer.stateView(doc);
	if (!documentState) return;
	const { restructured, ...update } = await documentRenderer.statePages(
		doc,
		paths,
	);
	if (restructured) {
		await broadcastDoc(deps, docName);
		return;
	}
	wsRegistry.broadcast({
		type: "state_pages",
		docName,
		documentState,
		...update,
		pages: unsentPages(deps.sentPages, docName, update),
		docList: await documents.list(),
	});
}

// This listener adapter is the intentional fan-out boundary between the bus and WebSocket clients.
// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
export function registerServerEvents(deps: ServerEventDeps): void {
	const {
		bus,
		collections,
		collectionCursors,
		documents,
		documentRenderer,
		itemWindows,
		mermaidDiagrams,
		structuredWorkspaces,
		wsRegistry,
		pending,
		store,
	} = deps;
	const broadcasters: BroadcastDeps = {
		sentPages: new Map(),
		collections,
		collectionCursors,
		documents,
		documentRenderer,
		structuredWorkspaces,
		wsRegistry,
		pending,
	};

	const loadEvents = ["document:created", "document:loaded"] as const;
	const mutationEvents = [
		"document:saved",
		"document:deleted",
		"canvas:changed",
		"element:updated",
	] as const;

	for (const event of loadEvents) {
		bus.on(
			event,
			async ({ docName }) => await broadcastDoc(broadcasters, docName, true),
		);
	}
	for (const event of mutationEvents) {
		bus.on(
			event,
			async ({ docName }) => await broadcastDoc(broadcasters, docName),
		);
	}
	bus.on("meta:updated", async ({ docName }) => {
		await mermaidDiagrams.refreshDocument(docName);
		await broadcastDoc(broadcasters, docName);
	});
	bus.on("document:pinned", async ({ docName, pinnedAt }) => {
		wsRegistry.broadcast({ type: "doc_pinned", name: docName, pinnedAt });
		if (documents.resolve(docName)?.meta.structuredWorkspace?.role === "item")
			wsRegistry.broadcast({
				type: "structured_workspaces_changed",
				workspaces: await structuredWorkspaces.listViews(),
			});
	});
	bus.on(
		"document:renamed",
		async ({ oldName, docName }) =>
			await broadcastRenamedDoc(broadcasters, oldName, docName),
	);
	bus.on("document-state:changed", async ({ docName, paths, attached }) => {
		if (attached) {
			await broadcastDoc(broadcasters, docName);
			return;
		}
		await broadcastStatePages(broadcasters, docName, paths);
	});
	bus.on(
		"structured-workspace:window-changed",
		async ({ workspaceId, collectionId }) => {
			wsRegistry.broadcast({
				type: "structured_collection_window",
				window: await itemWindows.current(workspaceId, collectionId),
			});
			const [index] = await store.listStructuredWorkspaceDocuments(
				workspaceId,
				{ role: "collection", collectionId },
			);
			if (index) await broadcastStatePages(broadcasters, index.name, [""]);
		},
	);
	bus.on(
		"document:flowed",
		async ({ docName }) => await broadcastDoc(broadcasters, docName),
	);
	bus.on(
		"document:focused",
		async ({ docName }) =>
			await broadcastDoc(broadcasters, docName, true, true),
	);

	bus.on("workspace:fit-view", () =>
		wsRegistry.broadcast({ type: "fit_view" }),
	);
	bus.on("charte:updated", async ({ name, css }) => {
		const refreshed = await mermaidDiagrams.refreshCharte(name);
		for (const docName of refreshed.docNames) {
			await bus.emit("element:updated", { docName, id: "html" });
		}
		wsRegistry.broadcast({ type: "charte_updated", name, css });
		for (const reference of await store.listDocumentsByCharte(name)) {
			if (reference.dataModel !== "state") continue;
			const doc = await documents.resolveOrLoad(reference.name);
			if (doc?.meta.charte === name && hasStateRenderSlot(doc)) {
				await broadcastDoc(broadcasters, doc.name);
			}
		}
	});
	bus.on("charte:removed", async ({ name }) => {
		const refreshed = await mermaidDiagrams.refreshCharte(name);
		for (const docName of refreshed.docNames) {
			await bus.emit("element:updated", { docName, id: "html" });
		}
		wsRegistry.broadcast({ type: "charte_removed", name });
	});

	const broadcastCollections = async () => {
		wsRegistry.broadcast({
			type: "collections_changed",
			collections: await collections.loadAll(),
		});
	};
	bus.on("collection:saved", broadcastCollections);
	bus.on("collection:deleted", broadcastCollections);
	bus.on("structured-workspace:changed", async () => {
		wsRegistry.broadcast({
			type: "structured_workspaces_changed",
			workspaces: await structuredWorkspaces.listViews(),
		});
	});
	bus.on("document-state:retention-changed", ({ docName, pruned }) => {
		wsRegistry.broadcast({
			type: "toast",
			key: "toast_state_revisions_pruned",
			params: { doc: docName, count: pruned },
			level: "info",
			duration: 3000,
		});
	});
	bus.on("collection-cursor:changed", async () => {
		wsRegistry.broadcast({
			type: "collection_cursors",
			cursors: await collectionCursors.snapshot(),
		});
	});

	bus.on("toast", ({ key, params, level, duration }) => {
		wsRegistry.broadcast({
			type: "toast",
			key,
			params,
			level: level ?? "info",
			duration: duration ?? 3000,
		});
	});
	bus.on("document:deleted", async ({ docName }) => {
		broadcasters.sentPages.delete(docName);
		wsRegistry.broadcast({ type: "doc_removed", name: docName });
		wsRegistry.broadcast({
			type: "annotations_changed",
			annotations: await pending.all(),
		});
	});
	bus.on("messages:acked", ({ ids }) =>
		wsRegistry.broadcast({ type: "ack_messages", ids }),
	);
	bus.on("annotations:changed", async () => {
		wsRegistry.broadcast({
			type: "annotations_changed",
			annotations: await pending.all(),
		});
	});
	bus.on("assets:changed", ({ categoryUpdates }) =>
		wsRegistry.broadcast({ type: "assets_changed", categoryUpdates }),
	);
	bus.on("settings:changed", (settings) =>
		wsRegistry.broadcast({ type: "settings", settings }),
	);
}

/** A state document whose pages draw a render slot, whose content follows
 * the charte. */
function hasStateRenderSlot(doc: Document): boolean {
	return (
		doc.dataModel === "state" &&
		doc.pages.some((page) => page.html?.includes(stateRenderAttribute))
	);
}

function rememberSentPages(
	sentPages: SentPages,
	docName: string,
	pages: { id: string; html?: string }[],
): void {
	sentPages.set(docName, new Map(pages.map((page) => [page.id, page.html])));
}

/**
 * The projections a client lacks. A full page list (`pageCount` set) whose
 * page ids match the last one sent keeps only the pages whose HTML changed;
 * any other update is sent whole.
 */
function unsentPages(
	sentPages: SentPages,
	docName: string,
	update: { pages: StatePageProjection[]; pageCount?: number },
): StatePageProjection[] {
	if (update.pageCount === undefined) return update.pages;
	const sent = sentPages.get(docName);
	sentPages.set(
		docName,
		new Map(update.pages.map((page) => [page.id ?? "", page.html])),
	);
	const sentIds = sent ? [...sent.keys()] : [];
	if (
		!sent ||
		sentIds.length !== update.pages.length ||
		update.pages.some((page, index) => page.id !== sentIds[index])
	) {
		return update.pages;
	}
	return update.pages.filter((page) => sent.get(page.id ?? "") !== page.html);
}
