import { createDocument } from "@maket/store";
import { createSQLiteStore } from "@maket/store-sqlite";
import { describe, expect, it } from "vitest";
import {
	createMermaidDiagramSpec,
	mermaidSpecAttribute,
	renderMermaidDiagram,
} from "../lib/mermaid-document.js";
import { createDocuments } from "./documents.js";
import { createMermaidDiagrams } from "./mermaid-diagrams.js";

describe("MermaidDiagrams", () => {
	it("refreshes and persists every diagram attached to an updated charte", async () => {
		const store = createSQLiteStore(":memory:");
		await store.saveCharte({
			name: "brand",
			tokens: { font: { body: "Inter" } },
		});
		const spec = createMermaidDiagramSpec("graph TD\n  A-->B", {});
		const oldCharte = await store.loadCharte("brand");
		if (!oldCharte) throw new Error("Missing test charte");
		const doc = createDocument({
			name: "doc",
			canvas: {
				format: "A4",
				orientation: "portrait",
				w: 210,
				h: 297,
				bg: "#fff",
			},
			meta: { charte: "brand" },
			pages: [
				{
					elements: [],
					html: `<div data-id="diagram" ${mermaidSpecAttribute(spec)}>${renderMermaidDiagram(spec, oldCharte)}</div>`,
				},
			],
		});
		await store.saveDoc(doc);
		const documents = createDocuments({ store });
		await store.saveCharte({
			name: "brand",
			tokens: { font: { body: "Fraunces" } },
		});

		const result = await createMermaidDiagrams({
			documents,
			store,
		}).refreshCharte("brand");

		expect(result).toEqual({ docNames: ["doc"], errors: [] });
		expect((await store.loadOne("doc"))?.pages[0]?.html).toContain("Fraunces");
		await store.close();
	});

	it("rerenders the diagrams of a document absent from memory when its metadata change", async () => {
		const store = createSQLiteStore(":memory:");
		await store.saveCharte({
			name: "brand",
			tokens: { font: { body: "Inter" } },
		});
		const spec = createMermaidDiagramSpec("graph TD\n  A-->B", {});
		await store.saveDoc(
			createDocument({
				name: "absent",
				canvas: {
					format: "A4",
					orientation: "portrait",
					w: 210,
					h: 297,
					bg: "#fff",
				},
				meta: { charte: "brand" },
				pages: [
					{
						elements: [],
						html: `<div data-id="diagram" ${mermaidSpecAttribute(spec)}>${renderMermaidDiagram(spec, null)}</div>`,
					},
				],
			}),
		);
		const documents = createDocuments({
			store,
			config: { DOCUMENT_CACHE_SIZE: 1 },
		});
		const result = await createMermaidDiagrams({
			documents,
			store,
		}).refreshDocument("absent");
		expect(result).toEqual({ docNames: ["absent"], errors: [] });
		expect((await store.loadOne("absent"))?.pages[0]?.html).toContain("Inter");
		await store.close();
	});

	it("rerenders one document when its attached charte changes or is detached", async () => {
		const store = createSQLiteStore(":memory:");
		await store.saveCharte({
			name: "brand",
			tokens: { font: { body: "Fraunces" } },
		});
		const spec = createMermaidDiagramSpec("graph TD\n  A-->B", {});
		const doc = createDocument({
			name: "doc",
			canvas: {
				format: "A4",
				orientation: "portrait",
				w: 210,
				h: 297,
				bg: "#fff",
			},
			pages: [
				{
					elements: [],
					html: `<div data-id="diagram" ${mermaidSpecAttribute(spec)}>${renderMermaidDiagram(spec, null)}</div>`,
				},
			],
		});
		await store.saveDoc(doc);
		const documents = createDocuments({ store });
		const diagrams = createMermaidDiagrams({ documents, store });

		const loaded = await documents.resolveOrLoad("doc");
		if (!loaded) throw new Error("Missing test document");
		loaded.meta.charte = "brand";
		expect((await diagrams.refreshDocument("doc")).docNames).toEqual(["doc"]);
		expect((await store.loadOne("doc"))?.pages[0]?.html).toContain("Fraunces");

		loaded.meta.charte = undefined;
		expect((await diagrams.refreshDocument("doc")).docNames).toEqual(["doc"]);
		expect((await store.loadOne("doc"))?.pages[0]?.html).not.toContain(
			"Fraunces",
		);
		await store.close();
	});
});
