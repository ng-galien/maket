import { createDocument, type Document } from "@maket/store";
import { createSQLiteStore } from "@maket/store-sqlite";
import { describe, expect, it, vi } from "vitest";
import { registerServerEvents } from "./server-events.js";
import { createBus } from "./services/bus.js";
import { createDocuments } from "./services/documents.js";

/** The lookups of the documents service, answered by `find`. */
function lookups(find: (name: string) => unknown) {
	return {
		resolveOrLoad: async (name: string) => find(name),
		hold: async (name: string, use: (document: unknown) => Promise<unknown>) =>
			await use(find(name)),
	};
}

describe("server Mermaid refresh propagation", () => {
	it("refreshes durable diagrams before broadcasting a charte update", async () => {
		const bus = createBus();
		const refreshCharte = vi.fn(async () => ({
			docNames: ["doc"],
			errors: [],
		}));
		const broadcast = vi.fn();
		const elementUpdated = vi.fn();
		bus.on("element:updated", elementUpdated);
		registerServerEvents({
			bus,
			collections: { loadAll: () => [] } as never,
			collectionCursors: { snapshot: () => [] } as never,
			documents: lookups(() => null) as never,
			documentRenderer: {} as never,
			itemWindows: {} as never,
			mermaidDiagrams: {
				refreshCharte,
				refreshDocument: vi.fn(async () => ({ docNames: [], errors: [] })),
			},
			structuredWorkspaces: { listViews: () => [] } as never,
			wsRegistry: { broadcast } as never,
			pending: { all: () => [] } as never,
			store: {
				listDocumentsByCharte: async () => [],
				listStructuredWorkspaceDocuments: async () => [],
			},
		});

		await bus.emit("charte:updated", { name: "brand", css: ":root {}" });

		expect(refreshCharte).toHaveBeenCalledWith("brand");
		expect(elementUpdated).toHaveBeenCalledWith({ docName: "doc", id: "html" });
		expect(broadcast).toHaveBeenCalledWith({
			type: "charte_updated",
			name: "brand",
			css: ":root {}",
		});
	});

	it("sends again a state document whose render slot follows the updated charte", async () => {
		const bus = createBus();
		const broadcast = vi.fn();
		const slotDoc = {
			name: "flow",
			dataModel: "state",
			meta: { charte: "brand" },
			pages: [
				{
					html: '<div data-maket-render="mermaid" data-maket-from="state.flow"></div>',
				},
			],
		};
		const otherDoc = {
			name: "other",
			dataModel: "state",
			meta: { charte: "brand" },
			pages: [{ html: "<p>{{state.title}}</p>" }],
		};
		const render = vi.fn((doc: unknown) => doc);
		registerServerEvents({
			bus,
			collections: { loadAll: () => [] } as never,
			collectionCursors: { snapshot: () => [] } as never,
			documents: {
				...lookups((name) => (name === "flow" ? slotDoc : otherDoc)),
				lightView: (doc: unknown) => doc,
				list: () => [],
				charteCss: () => "",
			} as never,
			documentRenderer: { render, stateView: () => null } as never,
			itemWindows: {} as never,
			mermaidDiagrams: {
				refreshCharte: vi.fn(async () => ({ docNames: [], errors: [] })),
				refreshDocument: vi.fn(async () => ({ docNames: [], errors: [] })),
			},
			structuredWorkspaces: { listViews: () => [] } as never,
			wsRegistry: { broadcast } as never,
			pending: { all: () => [] } as never,
			store: {
				listDocumentsByCharte: async () =>
					[slotDoc, otherDoc].map((doc) => ({
						id: doc.name,
						name: doc.name,
						category: "general",
						dataModel: "state" as const,
						locked: false,
						owner: null,
						generated: false,
						inline: false,
					})),
				listStructuredWorkspaceDocuments: async () => [],
			},
		});

		await bus.emit("charte:updated", { name: "brand", css: ":root {}" });

		expect(render).toHaveBeenCalledTimes(1);
		expect(render).toHaveBeenCalledWith(slotDoc);
		expect(broadcast).toHaveBeenCalledWith(
			expect.objectContaining({ type: "state", doc: slotDoc }),
		);
	});

	it("refreshes a document diagram before broadcasting changed metadata", async () => {
		const bus = createBus();
		const order: string[] = [];
		const refreshDocument = vi.fn(async () => {
			order.push("refresh");
			return { docNames: ["doc"], errors: [] };
		});
		const broadcast = vi.fn(() => order.push("broadcast"));
		registerServerEvents({
			bus,
			collections: { loadAll: () => [] } as never,
			collectionCursors: { snapshot: () => [] } as never,
			documents: {
				...lookups(() => ({ name: "doc", pages: [], meta: {} })),
				lightView: (doc: unknown) => doc,
				list: () => [],
				charteCss: () => "",
			} as never,
			documentRenderer: {
				render: (doc: unknown) => doc,
				stateView: () => null,
			} as never,
			itemWindows: {} as never,
			mermaidDiagrams: {
				refreshCharte: vi.fn(async () => ({ docNames: [], errors: [] })),
				refreshDocument,
			},
			structuredWorkspaces: { listViews: () => [] } as never,
			wsRegistry: { broadcast } as never,
			pending: { all: () => [] } as never,
			store: {
				listDocumentsByCharte: async () => [],
				listStructuredWorkspaceDocuments: async () => [],
			},
		});

		await bus.emit("meta:updated", { docName: "doc" });

		expect(refreshDocument).toHaveBeenCalledWith("doc");
		expect(order).toEqual(["refresh", "broadcast"]);
	});
});

describe("server document-state retention notice", () => {
	it("tells the user how many revisions a retention deleted", async () => {
		const bus = createBus();
		const broadcast = vi.fn();
		registerServerEvents({
			bus,
			collections: { loadAll: () => [] } as never,
			collectionCursors: { snapshot: () => [] } as never,
			documents: lookups(() => null) as never,
			documentRenderer: {} as never,
			itemWindows: {} as never,
			mermaidDiagrams: {
				refreshCharte: vi.fn(async () => ({ docNames: [], errors: [] })),
				refreshDocument: vi.fn(async () => ({ docNames: [], errors: [] })),
			},
			structuredWorkspaces: { listViews: () => [] } as never,
			wsRegistry: { broadcast } as never,
			pending: { all: () => [] } as never,
			store: {
				listDocumentsByCharte: async () => [],
				listStructuredWorkspaceDocuments: async () => [],
			},
		});

		await bus.emit("document-state:retention-changed", {
			docName: "Board",
			retention: 0,
			pruned: 12,
		});

		expect(broadcast).toHaveBeenCalledWith({
			type: "toast",
			key: "toast_state_revisions_pruned",
			params: { doc: "Board", count: 12 },
			level: "info",
			duration: 3000,
		});
	});
});

describe("server Structured Workspace propagation", () => {
	it("broadcasts the authoritative workspace views after a domain change", async () => {
		const bus = createBus();
		const broadcast = vi.fn();
		const workspaces = [{ id: "delivery", name: "Delivery" }];
		registerServerEvents({
			bus,
			collections: { loadAll: () => [] } as never,
			collectionCursors: { snapshot: () => [] } as never,
			documents: lookups(() => null) as never,
			documentRenderer: {} as never,
			itemWindows: {} as never,
			mermaidDiagrams: {
				refreshCharte: vi.fn(async () => ({ docNames: [], errors: [] })),
				refreshDocument: vi.fn(async () => ({ docNames: [], errors: [] })),
			},
			structuredWorkspaces: { listViews: () => workspaces } as never,
			wsRegistry: { broadcast } as never,
			pending: { all: () => [] } as never,
			store: {
				listDocumentsByCharte: async () => [],
				listStructuredWorkspaceDocuments: async () => [],
			},
		});

		await bus.emit("structured-workspace:changed", { workspaceId: "delivery" });

		expect(broadcast).toHaveBeenCalledWith({
			type: "structured_workspaces_changed",
			workspaces,
		});
	});

	it("broadcasts the collection window and the index pages after a window change", async () => {
		const bus = createBus();
		const broadcast = vi.fn();
		const listViews = vi.fn(() => []);
		const window = {
			workspaceId: "delivery",
			collectionId: "tasks",
			query: {},
			items: [],
			total: 0,
			fetchedAt: "2026-10-13T20:00:00.000Z",
		};
		const current = vi.fn(async () => window);
		const index = {
			name: "Delivery — Tasks",
			dataModel: "state",
			meta: {
				structuredWorkspace: {
					role: "collection",
					workspaceId: "delivery",
					collectionId: "tasks",
				},
			},
			pages: [],
		};
		const documentState = { revision: 1, data: {} };
		registerServerEvents({
			bus,
			collections: { loadAll: () => [] } as never,
			collectionCursors: { snapshot: () => [] } as never,
			documents: {
				...lookups((name) => (name === index.name ? index : null)),
				list: () => [],
			} as never,
			documentRenderer: {
				stateView: () => documentState,
				statePages: () => ({
					pages: [{ index: 0, id: "p", html: "<main></main>" }],
					pageCount: 1,
				}),
			} as never,
			itemWindows: { current },
			mermaidDiagrams: {
				refreshCharte: vi.fn(async () => ({ docNames: [], errors: [] })),
				refreshDocument: vi.fn(async () => ({ docNames: [], errors: [] })),
			},
			structuredWorkspaces: { listViews } as never,
			wsRegistry: { broadcast } as never,
			pending: { all: () => [] } as never,
			store: {
				listDocumentsByCharte: async () => [],
				listStructuredWorkspaceDocuments: async () => [
					{
						id: "index",
						name: index.name,
						category: "general",
						dataModel: "state" as const,
						locked: false,
						owner: index.meta.structuredWorkspace as never,
						generated: false,
						inline: false,
					},
				],
			},
		});

		await bus.emit("structured-workspace:window-changed", {
			workspaceId: "delivery",
			collectionId: "tasks",
		});

		expect(current).toHaveBeenCalledWith("delivery", "tasks");
		expect(broadcast.mock.calls.map(([message]) => message)).toEqual([
			{ type: "structured_collection_window", window },
			{
				type: "state_pages",
				docName: "Delivery — Tasks",
				documentState,
				pages: [{ index: 0, id: "p", html: "<main></main>" }],
				pageCount: 1,
				docList: [],
			},
		]);
		expect(listViews).not.toHaveBeenCalled();
	});
});

describe("server document pin propagation", () => {
	it("broadcasts a pin change as one document list update", async () => {
		const bus = createBus();
		const broadcast = vi.fn();
		registerServerEvents({
			bus,
			collections: { loadAll: () => [] } as never,
			collectionCursors: { snapshot: () => [] } as never,
			documents: lookups(() => null) as never,
			documentRenderer: {} as never,
			itemWindows: {} as never,
			mermaidDiagrams: {
				refreshCharte: vi.fn(async () => ({ docNames: [], errors: [] })),
				refreshDocument: vi.fn(async () => ({ docNames: [], errors: [] })),
			},
			structuredWorkspaces: { listViews: () => [] } as never,
			wsRegistry: { broadcast } as never,
			pending: { all: () => [] } as never,
			store: {
				listDocumentsByCharte: async () => [],
				listStructuredWorkspaceDocuments: async () => [],
			},
		});

		await bus.emit("document:pinned", {
			docName: "synthesis",
			pinnedAt: "2026-10-10T08:00:00.000Z",
		});
		await bus.emit("document:pinned", { docName: "synthesis", pinnedAt: null });

		expect(broadcast.mock.calls).toEqual([
			[
				{
					type: "doc_pinned",
					name: "synthesis",
					pinnedAt: "2026-10-10T08:00:00.000Z",
				},
			],
			[{ type: "doc_pinned", name: "synthesis", pinnedAt: null }],
		]);
	});
});

describe("server broadcasts of documents absent from memory", () => {
	function page(id: string, html: string) {
		return { id, name: id, elements: [], html };
	}

	async function setup(size = 1) {
		const store = createSQLiteStore(":memory:");
		const documents = createDocuments({
			store,
			config: { DOCUMENT_CACHE_SIZE: size },
		});
		const bus = createBus();
		const broadcast = vi.fn();
		registerServerEvents({
			bus,
			collections: { loadAll: () => [] } as never,
			collectionCursors: { snapshot: () => [] } as never,
			documents,
			documentRenderer: {
				render: async (doc: Document) => doc,
				stateView: async (doc: Document) =>
					doc.dataModel === "state" ? { schema: {}, data: {} } : null,
				statePages: async (doc: Document) => ({
					restructured: false,
					pages: doc.pages.map((entry) => ({
						id: entry.id,
						html: entry.html,
					})),
					pageCount: doc.pages.length,
				}),
			} as never,
			itemWindows: {} as never,
			mermaidDiagrams: {
				refreshCharte: vi.fn(async () => ({ docNames: [], errors: [] })),
				refreshDocument: vi.fn(async () => ({ docNames: [], errors: [] })),
			},
			structuredWorkspaces: { listViews: async () => ["views"] } as never,
			wsRegistry: { broadcast } as never,
			pending: { all: () => [] } as never,
			store,
			config: { DOCUMENT_CACHE_SIZE: size },
		});
		const sent = (type: string) =>
			broadcast.mock.calls
				.map(([message]) => message)
				.filter((message) => message.type === type);
		return { store, documents, bus, broadcast, sent };
	}

	function stored(name: string, init: Partial<Document> = {}) {
		return createDocument({
			name,
			canvas: {
				format: "A4",
				orientation: "portrait",
				w: 210,
				h: 297,
				bg: "#fff",
			},
			pages: [page(`${name}-1`, `<p>${name}</p>`)],
			...init,
		});
	}

	it("broadcasts a saved, a renamed and a state document read from the Store", async () => {
		const { store, bus, sent } = await setup();
		await store.saveDoc(stored("saved"));
		await store.saveDoc(stored("renamed"));
		await store.renameDoc("renamed", "renamed later");
		await store.saveDoc(stored("stateful", { dataModel: "state" }));
		await bus.emit("document:saved", { docName: "saved" });
		await bus.emit("document:renamed", {
			oldName: "renamed",
			docName: "renamed later",
		});
		await bus.emit("document-state:changed", {
			docName: "stateful",
			revision: 1,
			paths: [""],
		});
		expect(sent("state").map((message) => message.doc.name)).toEqual(["saved"]);
		expect(sent("state")[0].doc.pages[0].html).toBe("<p>saved</p>");
		expect(sent("doc_renamed")).toEqual([
			expect.objectContaining({
				oldName: "renamed",
				doc: expect.objectContaining({ name: "renamed later" }),
			}),
		]);
		expect(sent("state_pages")).toEqual([
			expect.objectContaining({
				docName: "stateful",
				pages: [{ id: "stateful-1", html: "<p>stateful</p>" }],
			}),
		]);
		await store.close();
	});

	it("tells the Workspaces of a pinned item document absent from memory", async () => {
		const { store, documents, bus, sent } = await setup();
		await store.saveDoc(
			stored("Item", {
				meta: {
					structuredWorkspace: {
						role: "item",
						workspaceId: "w",
						collectionId: "items",
						itemId: "one",
						bindingId: "item",
					},
				},
			}),
		);
		const pinned = await documents.pin("Item");
		await store.saveDoc(stored("other"));
		await documents.resolveOrLoad("other");
		await bus.emit("document:pinned", {
			docName: "Item",
			pinnedAt: pinned?.pinnedAt ?? null,
		});
		expect(sent("doc_pinned")).toHaveLength(1);
		expect(sent("structured_workspaces_changed")).toEqual([
			{ type: "structured_workspaces_changed", workspaces: ["views"] },
		]);
		await store.close();
	});

	it("keeps the last pages sent for a bounded number of documents, and sends whole the pages of a forgotten one", async () => {
		const { store, bus, sent } = await setup(2);
		for (const name of ["first", "second", "third"]) {
			await store.saveDoc(stored(name, { dataModel: "state" }));
			await bus.emit("document:saved", { docName: name });
		}
		for (const docName of ["first", "third"])
			await bus.emit("document-state:changed", {
				docName,
				revision: 1,
				paths: [""],
			});
		const [first, third] = sent("state_pages");
		expect(first).toMatchObject({ docName: "first" });
		expect(first.pages).toEqual([{ id: "first-1", html: "<p>first</p>" }]);
		expect(third).toMatchObject({ docName: "third", pages: [] });
		await store.close();
	});
});
