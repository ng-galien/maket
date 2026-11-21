import { renderDocumentStatePage } from "@maket/shared";
import { createDocument, type Document } from "@maket/store";
import { createSQLiteStore } from "@maket/store-sqlite";
import { parseHTML } from "linkedom";
import { describe, expect, it, vi } from "vitest";
import { decodeBundle } from "../lib/maket-format.js";
import { createBundleExportService } from "./bundle-export.js";
import { createBus } from "./bus.js";
import { createCollections } from "./collections.js";
import type { Config } from "./config.js";
import { createDocumentStates } from "./document-states.js";
import { createDocuments } from "./documents.js";
import { createStateRenderSlots } from "./state-render-slots.js";

describe("bundle export — Workspace collection copies", () => {
	it("exports a flowed collection page as authored pages after its flow is measured", async () => {
		const store = createSQLiteStore(":memory:");
		const bus = createBus();
		const documents = createDocuments({ store });
		const index = createDocument({
			name: "Delivery — Backlog",
			canvas: {
				format: "A4",
				orientation: "portrait",
				w: 210,
				h: 297,
				bg: "#fff",
			},
			meta: {
				structuredWorkspace: {
					role: "collection",
					workspaceId: "ws-1",
					collectionId: "backlog",
				},
			},
			pages: [{ name: "Index", elements: [], html: "<main></main>" }],
		});
		await store.saveDoc(index);
		const pageId = index.pages[0]?.id ?? "";
		const flowed = (document: Document): Document => ({
			...document,
			pages: [0, 1].map((rank) => ({
				id: rank === 0 ? pageId : `${pageId}~2`,
				name: rank === 0 ? "Index" : "Index (2)",
				elements: [],
				html: `<main>${rank + 1}</main>`,
				flow: { sourcePageId: pageId, index: rank, count: 2 },
			})),
		});
		const renderSettled = vi.fn(async (document: Document) => flowed(document));
		const service = createBundleExportService({
			documents,
			documentRenderer: {
				render: async (document) => document,
				renderSettled,
			},
			collections: createCollections({ bus, documents, store }),
			store,
			config: { EXPORTS_DIR: "/tmp" } as unknown as Config,
		});

		const result = await service.build({ names: ["Delivery — Backlog"] });

		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(renderSettled).toHaveBeenCalledTimes(1);
		const pages = result.documents[0]?.pages ?? [];
		expect(pages.map((page) => page.html)).toEqual([
			"<main>1</main>",
			"<main>2</main>",
		]);
		expect(pages[0]?.id).toBe(pageId);
		expect(pages[1]?.id).not.toContain("~");
		expect(pages.every((page) => page.flow === undefined)).toBe(true);
		await store.close();
	});
});

describe("bundle export — render slots", () => {
	it("freezes the drawn SVG of every slot so the static reader shows the diagram", async () => {
		const store = createSQLiteStore(":memory:");
		const bus = createBus();
		const documents = createDocuments({ store });
		const doc = createDocument({
			name: "Release flow",
			canvas: {
				format: "A4",
				orientation: "portrait",
				w: 210,
				h: 297,
				bg: "#fff",
			},
			pages: [
				{
					name: "Flow",
					elements: [],
					html: '<h1>{{state.title}}</h1><div data-maket-render="mermaid" data-maket-from="state.flow"></div>',
				},
			],
		});
		await documents.create(doc);
		const documentStates = createDocumentStates({ store, bus, documents });
		const schema = {
			type: "object",
			properties: {
				title: { type: "string" },
				flow: { type: "string", format: "maket-mermaid" },
			},
		};
		const data = {
			title: "Release",
			flow: "flowchart LR\n  Draft --> Signed",
		};
		await documentStates.initialize(doc.name, schema, data);
		await documents.change(doc.name, () => undefined);
		const service = createBundleExportService({
			documents,
			documentRenderer: { render: async (document) => document },
			collections: createCollections({ bus, documents, store }),
			store,
			config: { EXPORTS_DIR: "/tmp" } as unknown as Config,
			stateRenderSlots: createStateRenderSlots({ documents }),
		});

		const result = await service.build({
			names: [doc.name],
			includeAssets: false,
		});
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		const bundle = await decodeBundle(result.buffer);
		const exported = bundle.documents[0];
		const snapshot = bundle.documentStates[0];
		expect(exported?.pages[0]?.html).toBe(doc.pages[0]?.html);
		expect(snapshot?.data).toEqual(data);
		expect(Object.keys(snapshot?.renderedSlots ?? {})).toEqual(["/flow"]);

		const readerHtml = renderDocumentStatePage(
			exported?.pages[0] ?? {},
			snapshot?.data ?? {},
			{
				schema: snapshot?.schema,
				renderSlot: (slot) => snapshot?.renderedSlots?.[slot.pointer] ?? "",
			},
		).html;
		const { document } = parseHTML(`<html><body>${readerHtml}</body></html>`);
		const slot = document.querySelector('[data-maket-render="mermaid"]');
		expect(slot?.querySelector("svg")).not.toBeNull();
		expect(slot?.textContent).toContain("Signed");
		await store.close();
	});
});

describe("bundle export — collections a collection cites", () => {
	it("joins the collections a bound collection cites, in a chain, once each", async () => {
		const store = createSQLiteStore(":memory:");
		const bus = createBus();
		const documents = createDocuments({ store });
		const schema = (id: string, cites: string | null) => ({
			$id: `urn:maket:${id}`,
			type: "object",
			properties: { name: { type: "string" } },
			...(cites ? { allOf: [{ $ref: `urn:maket:${cites}` }] } : {}),
		});
		const member = { id: "m1", position: 0, data: { name: "Ada" } };
		await store.saveCollection({
			name: "c",
			schema: schema("c", null),
			members: [member],
		});
		await store.saveCollection({
			name: "b",
			schema: schema("b", "c"),
			members: [member],
		});
		await store.saveCollection({
			name: "a",
			schema: schema("a", "b"),
			members: [member],
		});
		await store.saveCollection({
			name: "also-a",
			schema: { type: "object", allOf: [{ $ref: "urn:maket:a" }] },
			members: [member],
		});
		const canvas = {
			format: "A4",
			orientation: "portrait",
			w: 210,
			h: 297,
			bg: "#fff",
		};
		await store.saveDoc(
			createDocument({
				name: "Fiche",
				canvas,
				pages: [
					{
						name: "A",
						elements: [],
						html: "<main>{{ name }}</main>",
						collection: { name: "a" },
					},
					{
						name: "Also",
						elements: [],
						html: "<main>{{ name }}</main>",
						collection: { name: "also-a" },
					},
				],
			}),
		);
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

		const result = await service.build({ names: ["Fiche"] });

		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.collections.map((collection) => collection.name)).toEqual([
			"a",
			"also-a",
			"b",
			"c",
		]);
		const bundle = await decodeBundle(result.buffer);
		expect(
			bundle.collections.map((collection) => collection.name).sort(),
		).toEqual(["a", "also-a", "b", "c"]);
		await store.close();
	});
});
