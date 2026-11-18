import { createDocument, type DocMeta, type Store } from "@maket/store";
import { createSQLiteStore } from "@maket/store-sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	createMermaidDiagramSpec,
	mermaidSpecAttribute,
	renderMermaidDiagram,
} from "../lib/mermaid-document.js";
import { createMaketDocTool } from "../tools/documents.js";
import { createBundleExportService } from "./bundle-export.js";
import { createBus } from "./bus.js";
import { createCollectionCursors } from "./collection-cursor.js";
import { createCollections } from "./collections.js";
import type { Config } from "./config.js";
import { createDocuments } from "./documents.js";
import { createMermaidDiagrams } from "./mermaid-diagrams.js";

const canvas = {
	format: "A4",
	orientation: "portrait",
	w: 210,
	h: 297,
	bg: "#fff",
};

function makeDoc(
	name: string,
	init: {
		category?: string;
		meta?: DocMeta;
		collection?: string;
		html?: string;
		pinnedAt?: string;
	} = {},
) {
	return createDocument({
		name,
		canvas,
		category: init.category,
		meta: init.meta,
		pinnedAt: init.pinnedAt,
		pages: [
			{
				id: `${name}-page`,
				name: "P1",
				elements: [],
				html: init.html ?? `<p data-id="x">${name}</p>`,
				collection: init.collection ? { name: init.collection } : undefined,
			},
		],
	});
}

/** Make every read of a whole document fail from now on. */
function refuseDocumentReads(store: Store): void {
	for (const method of ["loadAll", "loadOne", "loadById"] as const)
		vi.spyOn(store, method).mockImplementation(async () => {
			throw new Error(`${method} reads a whole document`);
		});
}

const stores: Store[] = [];
afterEach(async () => {
	vi.restoreAllMocks();
	for (const store of stores.splice(0)) await store.close();
});

/** A Store holding documents the memory of the service does not hold. */
async function populated() {
	const store = createSQLiteStore(":memory:");
	stores.push(store);
	const bus = createBus();
	const documents = createDocuments({ store });
	await documents.loadAll();
	await store.saveCollection({
		name: "clients",
		schema: { type: "object", properties: { name: { type: "string" } } },
		members: [{ id: "m1", position: 0, data: { name: "Ada" } }],
	});
	await store.saveCollection({
		name: "unused",
		schema: { type: "object" },
		members: [],
	});
	await store.saveDocs([
		makeDoc("bound", { collection: "clients", category: "Shelf" }),
		makeDoc("nested", { category: "Shelf/Inner" }),
		makeDoc("free"),
	]);
	return { store, bus, documents };
}

describe("searches across documents read the Store", () => {
	it("refuses to delete a collection naming the stored documents bound to it, and deletes an unused one, without reading a whole document", async () => {
		const { store, bus, documents } = await populated();
		const collections = createCollections({ bus, documents, store });
		refuseDocumentReads(store);
		await expect(collections.delete("clients")).rejects.toThrow(
			'Collection "clients" is used by bound. Unbind it before deleting.',
		);
		expect(await collections.delete("unused")).toBe(true);
		expect(documents.resolve("bound")).toBeNull();
	});

	it("takes the cursor of a stored page bound to a collection into the snapshot, and drops a cursor whose page left the collection, without reading a whole document", async () => {
		const { store, bus, documents } = await populated();
		const cursors = createCollectionCursors({ bus, documents, store });
		await cursors.load();
		refuseDocumentReads(store);
		const snapshot = await cursors.snapshot();
		expect(snapshot).toEqual([
			expect.objectContaining({
				docName: "bound",
				pageIndex: 0,
				collection: "clients",
				memberId: "m1",
			}),
		]);
		const [stored] = await store.loadAllCollectionCursors();
		expect(stored).toMatchObject({ pageId: "bound-page" });
		vi.restoreAllMocks();
		await documents.change("bound", (document) => {
			const page = document.pages[0];
			if (page) page.collection = undefined;
		});
		refuseDocumentReads(store);
		await bus.emit("collection:saved", { name: "clients" });
		expect(await cursors.snapshot()).toEqual([]);
	});

	it("moves a category with its stored documents, last saved at the end of the library, without reading a whole document", async () => {
		const { store, documents } = await populated();
		refuseDocumentReads(store);
		const result = await documents.moveCategory("Shelf", "Archive");
		expect(result.moved.sort()).toEqual(["bound", "nested"]);
		vi.restoreAllMocks();
		expect((await store.loadOne("bound"))?.category).toBe("Archive");
		expect((await store.loadOne("nested"))?.category).toBe("Archive/Inner");
		expect((await documents.list()).map((entry) => entry.name)).toEqual([
			"free",
			"bound",
			"nested",
		]);
	});

	it("refuses to move a category holding a stored item document, opened or not", async () => {
		const { store, documents } = await populated();
		await store.saveDoc(
			makeDoc("row", {
				category: "Shelf",
				meta: {
					structuredWorkspace: {
						role: "item",
						workspaceId: "ws",
						collectionId: "items",
						itemId: "one",
						bindingId: "item",
					},
				},
			}),
		);
		expect(await documents.moveCategory("Shelf", "Archive")).toEqual({
			moved: [],
			ownedDocName: "row",
		});
		expect((await store.loadOne("bound"))?.category).toBe("Shelf");
	});

	it("pins a document after a pin the memory does not hold, without reading a whole document", async () => {
		const { store, documents } = await populated();
		await documents.create(makeDoc("held"));
		const later = new Date(Date.now() + 60_000).toISOString();
		await store.saveDoc(makeDoc("pinned elsewhere", { pinnedAt: later }));
		refuseDocumentReads(store);
		const pinned = await documents.pin("held");
		expect(Date.parse(pinned?.pinnedAt ?? "")).toBeGreaterThan(
			Date.parse(later),
		);
	});

	it("lets maket_doc delete a document when another stored document stays in the library", async () => {
		const { store, bus, documents } = await populated();
		await store.deleteDoc("bound");
		await store.deleteDoc("nested");
		const tool = createMaketDocTool({
			documents,
			bus,
			store,
			config: {} as never,
			bundleExportService: {} as never,
			bundleImportService: {} as never,
			pageComposition: {} as never,
		});
		await documents.resolveOrLoad("free");
		await store.saveDoc(makeDoc("stored only"));
		const deleted = await tool.handler(
			{ action: "delete", doc: "free" },
			{} as never,
		);
		expect(deleted.isError).toBeUndefined();
		const last = await tool.handler(
			{ action: "delete", doc: "stored only" },
			{} as never,
		);
		expect(JSON.stringify(last.content)).toContain(
			"Cannot delete the only document",
		);
	});

	it("rerenders the diagrams of a stored document the memory does not hold when its charte changes", async () => {
		const { store, documents } = await populated();
		await store.saveCharte({
			name: "brand",
			tokens: { font: { body: "Fraunces" } },
		});
		const spec = createMermaidDiagramSpec("graph TD\n  A-->B", {});
		await store.saveDoc(
			makeDoc("diagram", {
				meta: { charte: "brand" },
				html: `<div data-id="diagram" ${mermaidSpecAttribute(spec)}>${renderMermaidDiagram(spec, null)}</div>`,
			}),
		);
		expect(documents.resolve("diagram")).toBeNull();
		const refreshed = await createMermaidDiagrams({
			documents,
			store,
		}).refreshCharte("brand");
		expect(refreshed.docNames).toEqual(["diagram"]);
		expect((await store.loadOne("diagram"))?.pages[0]?.html).toContain(
			"Fraunces",
		);
	});

	it("exports every stored document, those the memory does not hold included", async () => {
		const { store, bus, documents } = await populated();
		const service = createBundleExportService({
			documents,
			documentRenderer: {
				render: async (document) => document,
				renderSettled: async (document) => document,
			},
			collections: createCollections({ bus, documents, store }),
			store,
			config: { EXPORTS_DIR: "/tmp" } as unknown as Config,
		});
		const result = await service.build();
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.documents.map((document) => document.name).sort()).toEqual([
			"bound",
			"free",
			"nested",
		]);
	});
});
