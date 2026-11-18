import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Collection } from "@maket/shared";
import type { Store } from "@maket/store";
import { createDocument } from "@maket/store";
import { createSQLiteStore } from "@maket/store-sqlite";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startTestApp } from "../../tests/helpers.js";
import {
	decodeBundle,
	encodeBundleV1,
	encodeBundleV2,
} from "../lib/maket-format.js";
import {
	type BundleExportService,
	createBundleExportService,
} from "../services/bundle-export.js";
import {
	type BundleImportService,
	createBundleImportService,
} from "../services/bundle-import.js";
import { createBus } from "../services/bus.js";
import {
	type CollectionRenderer,
	createCollectionRenderer,
} from "../services/collection-renderer.js";
import {
	type Collections,
	createCollections,
} from "../services/collections.js";
import type { Config } from "../services/config.js";
import {
	createDocumentRenderer,
	type DocumentRenderer,
} from "../services/document-renderer.js";
import { createDocumentStateMutations } from "../services/document-state-mutations.js";
import {
	createDocumentStates,
	type DocumentStates,
} from "../services/document-states.js";
import { createDocuments, type Documents } from "../services/documents.js";
import { createItemSources } from "../services/item-sources/item-sources.js";
import { createItemWindows } from "../services/item-windows.js";
import { createPageComposition } from "../services/page-composition.js";
import type { PdfService } from "../services/pdf.js";
import { createStateRenderer } from "../services/state-renderer.js";
import {
	createStructuredWorkspaces,
	type StructuredWorkspaces,
	type StructuredWorkspacesDeps,
} from "../services/structured-workspaces.js";
import { createMaketDocTool } from "../tools/documents.js";
import { createExportRouter } from "./export.routes.js";

const NO_EXTRA = {} as any;
const HISTORICAL_V1_BUNDLE = Buffer.from(
	readFileSync(
		new URL("./fixtures/historical-v1.maket.b64", import.meta.url),
		"utf8",
	).trim(),
	"base64",
);

describe("export routes — .maket bundle", () => {
	let store: Store;
	let documents: Documents;
	let collections: Collections;
	let collectionRenderer: CollectionRenderer;
	let documentRenderer: DocumentRenderer;
	let documentStates: DocumentStates;
	let structuredWorkspaces: StructuredWorkspaces;
	let bundleExportService: BundleExportService;
	let bundleImportService: BundleImportService;
	let config: Config;
	let testDir: string;
	let baseUrl: string;
	let close: () => Promise<void>;
	let bus: ReturnType<typeof createBus>;
	let pdfService: { render: ReturnType<typeof vi.fn> };

	beforeEach(async () => {
		testDir = mkdtempSync(join(tmpdir(), "maket-export-routes-"));
		const assetsDir = join(testDir, "assets");
		const exportsDir = join(testDir, "exports");
		mkdirSync(assetsDir);
		mkdirSync(exportsDir);
		config = {
			DATA_DIR: testDir,
			ASSETS_DIR: assetsDir,
			EXPORTS_DIR: exportsDir,
			DOCS_DIR: join(testDir, "documents"),
		} as Config;
		store = createSQLiteStore(":memory:");
		bus = createBus();
		documents = createDocuments({ store });
		collections = createCollections({ bus, documents, store });
		collectionRenderer = createCollectionRenderer({ collections });
		documentStates = createDocumentStates({ bus, documents, store });
		structuredWorkspaces = structuredWorkspacesWithSources({
			bus,
			documents,
			documentStates,
			store,
		});
		documentRenderer = createDocumentRenderer({
			collectionRenderer,
			stateRenderer: createStateRenderer({ documentStates }),
			structuredWorkspaces,
		});
		bundleExportService = createBundleExportService({
			documents,
			documentRenderer,
			collections,
			store,
			config,
			structuredWorkspaces,
		});
		bundleImportService = createBundleImportService({
			documents,
			documentStates,
			store,
			bus,
			config,
			structuredWorkspaces,
		});
		pdfService = {
			render: vi.fn(async () => ({
				buffer: Buffer.from("%PDF-test"),
				pageCount: 1,
			})),
		};

		const app = express();
		app.use(
			createExportRouter({
				config,
				documents,
				bundleExportService,
				bundleImportService,
				documentRenderer,
				pdfService: pdfService as unknown as PdfService,
			}),
		);
		({ baseUrl, close } = await startTestApp(app));
	});

	afterEach(async () => {
		await close();
		await store.close();
		rmSync(testDir, { recursive: true, force: true });
	});

	function makeDoc(name: string) {
		return createDocument({
			name,
			canvas: {
				format: "A4",
				orientation: "portrait",
				w: 210,
				h: 297,
				bg: "#fff",
			},
			meta: { charte: "brand" },
			pages: [
				{ name: "P1", elements: [], html: `<div data-id="e0">${name}</div>` },
			],
		});
	}

	function makeCollection(): Collection {
		return {
			name: "clients",
			schema: {
				type: "object",
				properties: { client_name: { type: "string" } },
			},
			members: [
				{ id: "member_1", position: 0, data: { client_name: "Acme" } },
				{ id: "member_2", position: 1, data: { client_name: "Globex" } },
			],
		};
	}

	it("GET /api/export-maket?name=... streams a v2 ZIP bundle that re-imports", async () => {
		await store.saveDoc(makeDoc("poster"));
		await store.saveCharte({
			name: "brand",
			tokens: { color: { primary: "#abc" } },
		});
		await documents.loadAll();

		const res = await fetch(`${baseUrl}/api/export-maket?name=poster`);
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toBe("application/zip");
		const buf = Buffer.from(await res.arrayBuffer());
		// ZIP magic bytes
		expect(buf[0]).toBe(0x50);
		expect(buf[1]).toBe(0x4b);

		// Re-import via POST on the same server — the doc must collide-rename
		const importRes = await fetch(`${baseUrl}/api/import-maket`, {
			method: "POST",
			headers: { "Content-Type": "application/zip" },
			body: new Uint8Array(buf),
		});
		expect(importRes.status).toBe(200);
		const json = (await importRes.json()) as {
			documents: string[];
			renamed: { from: string; to: string }[];
			chartesSkipped: string[];
		};
		expect(json.documents).toEqual(["poster (imported)"]);
		expect(json.renamed).toEqual([{ from: "poster", to: "poster (imported)" }]);
		expect(json.chartesSkipped).toEqual(["brand"]);
	});

	it("round-trips a state-backed document as a fresh current snapshot", async () => {
		const doc = makeDoc("living-checklist");
		const page = doc.pages[0];
		if (!page) throw new Error("Expected fixture page");
		page.html = "<h1>{{ state.title }}</h1>";
		await store.saveDoc(doc);
		await documents.loadAll();
		await documentStates.initialize(
			"living-checklist",
			{
				type: "object",
				properties: { title: { type: "string" } },
				required: ["title"],
			},
			{ title: "Draft" },
		);
		await documentStates.update("living-checklist", 1, { title: "Current" });

		const exportRes = await fetch(
			`${baseUrl}/api/export-maket?name=living-checklist`,
		);
		expect(exportRes.status).toBe(200);
		const importRes = await fetch(`${baseUrl}/api/import-maket`, {
			method: "POST",
			headers: { "Content-Type": "application/zip" },
			body: new Uint8Array(await exportRes.arrayBuffer()),
		});
		expect(importRes.status).toBe(200);
		expect(await importRes.json()).toEqual(
			expect.objectContaining({
				documents: ["living-checklist (imported)"],
				statesImported: 1,
			}),
		);
		const imported = await documents.resolveOrLoad(
			"living-checklist (imported)",
		);
		expect(imported?.dataModel).toBe("state");
		const state = await documentStates.get("living-checklist (imported)");
		expect(state?.current).toEqual(
			expect.objectContaining({ revision: 1, data: { title: "Current" } }),
		);
		expect(
			await documentStates.history("living-checklist (imported)"),
		).toHaveLength(1);
	});

	it("exports a Structured Workspace item document rendered, without state, as a detached portable document that can be deleted after import", async () => {
		const doc = makeDoc("workspace-item");
		doc.meta.structuredWorkspace = {
			role: "item",
			workspaceId: "workspace-1",
			collectionId: "backlog",
			itemId: "task-1",
			bindingId: "task",
		};
		const page = doc.pages[0];
		if (!page) throw new Error("Expected fixture page");
		page.html = "<h1>{{ state.title }}</h1>";
		page.provenance = {
			kind: "template",
			workspaceId: "workspace-1",
			templateDocumentId: "template-1",
			templatePageId: "template-page-1",
		};
		await store.saveDoc(doc);
		await store.saveDoc(makeDoc("library-anchor"));
		await documents.loadAll();
		await documentStates.initialize(
			doc.name,
			{
				type: "object",
				properties: { title: { type: "string" } },
				required: ["title"],
			},
			{ title: "Portable" },
		);

		const exportResponse = await fetch(
			`${baseUrl}/api/export-maket?name=${encodeURIComponent(doc.name)}`,
		);
		expect(exportResponse.status).toBe(200);
		const bytes = Buffer.from(await exportResponse.arrayBuffer());
		const bundle = await decodeBundle(bytes);
		expect(bundle.documents[0]?.meta?.structuredWorkspace).toBeUndefined();
		expect(bundle.documents[0]?.pages[0]?.provenance).toBeUndefined();
		expect(bundle.documents[0]?.pages[0]?.html).toContain("Portable");
		expect(bundle.documentStates).toEqual([]);

		const importResponse = await fetch(`${baseUrl}/api/import-maket`, {
			method: "POST",
			headers: { "Content-Type": "application/zip" },
			body: new Uint8Array(bytes),
		});
		expect(importResponse.status).toBe(200);
		const importedName = "workspace-item (imported)";
		const imported = await documents.resolveOrLoad(importedName);
		expect(imported).toMatchObject({
			name: importedName,
			dataModel: "static",
		});
		expect(imported?.meta.structuredWorkspace).toBeUndefined();
		expect(imported?.pages[0]?.provenance).toBeUndefined();
		expect(imported?.pages[0]?.html).toContain("Portable");
		expect(await documentStates.get(importedName)).toBeNull();

		const tool = createMaketDocTool({
			documents,
			bus,
			store,
			config,
			bundleExportService,
			bundleImportService,
			pageComposition: compositionFor(store, bus, documents),
		});
		const deleted = await tool.handler(
			{ action: "delete", doc: importedName },
			NO_EXTRA,
		);
		expect(deleted.isError).toBeUndefined();
		expect(await documents.resolveOrLoad(importedName)).toBeNull();
		expect(await store.loadOne(importedName)).toBeNull();
	});

	it("round-trips a populated Structured Workspace collection projection through HTTP and MCP", async () => {
		const detailTemplate = makeDoc("Task detail template");
		const detailPage = detailTemplate.pages[0];
		if (!detailPage) throw new Error("Expected detail template page");
		detailPage.html = "<h1>{{ state.title }}</h1>";
		const compactTemplate = makeDoc("Task compact template");
		const compactPage = compactTemplate.pages[0];
		if (!compactPage) throw new Error("Expected compact template page");
		compactPage.html =
			'<article data-maket-compact-root><strong>{{ state.title }}</strong><button class="open-task" type="button" data-maket-action="open-document">Open task</button><a class="view-task" href="/documents/missing" data-maket-action="open-document">View task</a></article>';
		const collectionTemplate = makeDoc("Backlog collection template");
		const collectionPage = collectionTemplate.pages[0];
		if (!collectionPage) throw new Error("Expected collection template page");
		collectionPage.html =
			'<main><h1>Backlog</h1><section data-maket-structured-items="task"></section></main>';
		for (const document of [
			detailTemplate,
			compactTemplate,
			collectionTemplate,
		]) {
			await store.saveDoc(document);
		}
		await documents.loadAll();

		await structuredWorkspaces.create({
			name: "Delivery",
			dataSchema: {
				$defs: {
					task: {
						type: "object",
						properties: {
							kind: { const: "task" },
							title: { type: "string" },
							id: { type: "string" },
						},
						required: ["kind", "title", "id"],
						additionalProperties: false,
					},
				},
				oneOf: [{ $ref: "#/$defs/task" }],
			},
			representationSchema: {
				version: 1,
				collections: {
					backlog: {
						name: "Backlog",
						identity: "/id",
						collectionTemplateDocumentId: collectionTemplate.name,
						bindings: {
							task: {
								schemaPath: "/$defs/task",
								detailTemplateDocumentId: detailTemplate.name,
								compactTemplateDocumentId: compactTemplate.name,
							},
						},
					},
				},
			},
		});
		await structuredWorkspaces.addItem({
			workspace: "Delivery",
			itemId: "task-1",
			collectionId: "backlog",
			bindingId: "task",
			documentName: "Ship the release",
			data: { id: "task-1", kind: "task", title: "Ship the release" },
		});
		expect(await documents.resolveOrLoad("Ship the release")).toBeNull();
		const collectionName = "Delivery — Backlog";

		const httpResponse = await fetch(
			`${baseUrl}/api/export-maket?name=${encodeURIComponent(collectionName)}`,
		);
		expect(httpResponse.status).toBe(200);
		const httpBytes = Buffer.from(await httpResponse.arrayBuffer());
		const httpBundle = await decodeBundle(httpBytes);
		const exportedHtml = httpBundle.documents[0]?.pages[0]?.html;
		expect(exportedHtml).toContain("Ship the release");
		expect(exportedHtml).toContain("Open task");
		expect(exportedHtml).toContain("View task");
		expect(exportedHtml).not.toMatch(/<button(?:\s|>)/);
		expect(exportedHtml).not.toMatch(/<a(?:\s|>)/);
		expect(exportedHtml).not.toContain("href=");
		expect(exportedHtml).not.toContain("tabindex=");
		expect(exportedHtml).not.toContain('role="button"');
		expect(exportedHtml).not.toContain("open-document");
		expect(exportedHtml).not.toContain("data-maket-document");
		expect(httpBundle.documents[0]?.dataModel).toBe("static");
		expect(httpBundle.documents[0]?.meta?.structuredWorkspace).toBeUndefined();
		expect(httpBundle.documentStates).toEqual([]);

		const tool = createMaketDocTool({
			documents,
			bus,
			store,
			config,
			bundleExportService,
			bundleImportService,
			pageComposition: compositionFor(store, bus, documents),
		});
		const mcpResponse = await tool.handler(
			{
				action: "export",
				doc: collectionName,
				output: "structured-collection",
			},
			NO_EXTRA,
		);
		expect(mcpResponse.isError).toBeUndefined();
		const mcpText = (mcpResponse.content[0] as { text: string }).text;
		const mcpPath = mcpText.match(/→ (\S+\.maket)/)?.[1];
		expect(mcpPath).toBeDefined();
		const mcpBundle = await decodeBundle(readFileSync(mcpPath as string));
		const { exportedAt: _httpExportedAt, ...httpPortableContent } = httpBundle;
		const { exportedAt: _mcpExportedAt, ...mcpPortableContent } = mcpBundle;
		expect(mcpPortableContent).toEqual(httpPortableContent);

		const collectionDocument = await documents.resolveOrLoad(collectionName);
		const sourceWorkspace = await structuredWorkspaces.get("Delivery");
		if (!collectionDocument || !sourceWorkspace)
			throw new Error("Expected source collection");
		collectionDocument.pages.push({
			id: "collection-note",
			name: "User notes",
			elements: [],
			html: '<img src="/assets/collection-note.png"><p>Keep collection notes</p>',
			provenance: {
				kind: "instance",
				workspaceId: sourceWorkspace.id,
			},
		});
		await documents.change(collectionName, () => undefined);
		writeFileSync(
			join(config.ASSETS_DIR, "collection-note.png"),
			Buffer.from("note-asset"),
		);
		await store.saveAnnotation({
			id: "collection-note-annotation",
			docName: collectionName,
			pageIndex: 1,
			type: "note",
			text: "Keep annotation",
			ts: 1,
		});
		const aggregate = await bundleExportService.build({
			names: [
				collectionTemplate.name,
				compactTemplate.name,
				detailTemplate.name,
				"Ship the release",
				collectionName,
			],
		});
		expect(aggregate.ok).toBe(true);
		if (!aggregate.ok) throw new Error(aggregate.message);
		const aggregateBundle = await decodeBundle(aggregate.buffer);
		expect(aggregateBundle.structuredWorkspaces).toHaveLength(1);
		expect(aggregateBundle.structuredWorkspaces[0]?.items).toEqual([
			expect.objectContaining({
				id: "task-1",
				documentName: "Ship the release",
				data: { id: "task-1", kind: "task", title: "Ship the release" },
				revision: 1,
			}),
		]);
		expect(
			aggregateBundle.documentStates.map(({ documentId }) => documentId),
		).not.toContain(
			aggregateBundle.structuredWorkspaces[0]?.items[0]?.documentId,
		);
		expect(aggregateBundle.documents.map(({ name }) => name)).toContain(
			collectionName,
		);
		expect(aggregateBundle.documents.map(({ name }) => name)).toContain(
			"Ship the release",
		);
		expect(documents.resolve("Ship the release")).toBeNull();
		expect(await store.loadOne("Ship the release")).toBeNull();
		const everything = await bundleExportService.build();
		expect(everything.ok).toBe(true);
		if (!everything.ok) throw new Error(everything.message);
		expect(
			(await decodeBundle(everything.buffer)).documents.map(({ name }) => name),
		).toContain("Ship the release");
		expect(documents.resolve("Ship the release")).toBeNull();
		expect(await store.loadOne("Ship the release")).toBeNull();
		const restored = await bundleImportService.restore(aggregateBundle);
		expect(restored.structuredWorkspacesImported).toEqual([
			"Delivery (imported)",
		]);
		const restoredWorkspace = await structuredWorkspaces.get(
			"Delivery (imported)",
		);
		expect(restoredWorkspace?.integrity).toEqual({
			status: "ready",
			issues: [],
		});
		const restoredCollectionName =
			restoredWorkspace?.collectionDocuments[0]?.documentName;
		if (!restoredWorkspace || !restoredCollectionName)
			throw new Error("Expected restored collection");
		expect(restored.documents).toContain(restoredCollectionName);
		for (const documentName of restored.documents)
			expect(await documents.resolveOrLoad(documentName)).not.toBeNull();
		const restoredCollection = await documents.resolveOrLoad(
			restoredCollectionName,
		);
		if (!restoredCollection) throw new Error("Expected restored document");
		expect(restoredCollection.pages[1]).toMatchObject({
			name: "User notes",
			html: expect.stringContaining("Keep collection notes"),
			provenance: { kind: "instance", workspaceId: restoredWorkspace.id },
		});
		expect(aggregateBundle.assets.map((asset) => asset.relPath)).toContain(
			"collection-note.png",
		);
		expect(await store.loadAnnotations()).toContainEqual(
			expect.objectContaining({
				docName: restoredCollectionName,
				text: "Keep annotation",
				pageIndex: 1,
			}),
		);
		const before = (await store.loadAll())
			.map((document) => document.name)
			.sort();
		const cacheBefore = (await store.listDocumentNames()).sort();
		const created = vi.fn();
		bus.on("document:created", created);
		const brokenBundle = structuredClone(aggregateBundle);
		const brokenCollection =
			brokenBundle.structuredWorkspaces[0]?.workspace.representationSchema
				.collections.backlog;
		if (!brokenCollection) throw new Error("Expected portable collection");
		brokenCollection.collectionTemplateDocumentId = "missing-template";
		await expect(bundleImportService.restore(brokenBundle)).rejects.toThrow(
			"was not imported",
		);
		expect(
			(await store.loadAll()).map((document) => document.name).sort(),
		).toEqual(before);
		expect((await store.listDocumentNames()).sort()).toEqual(cacheBefore);
		for (const snapshot of brokenBundle.documents)
			if (!cacheBefore.includes(snapshot.name))
				expect(documents.resolve(snapshot.name)).toBeNull();
		expect(created).not.toHaveBeenCalled();
		expect(
			(await structuredWorkspaces.getItem(restoredWorkspace.id, "task-1"))
				?.data,
		).toEqual({
			id: "task-1",
			kind: "task",
			title: "Ship the release",
		});

		const targetDir = join(testDir, "clean-target");
		const targetAssetsDir = join(targetDir, "assets");
		const targetExportsDir = join(targetDir, "exports");
		mkdirSync(targetDir);
		mkdirSync(targetAssetsDir);
		mkdirSync(targetExportsDir);
		const targetConfig = {
			DATA_DIR: targetDir,
			ASSETS_DIR: targetAssetsDir,
			EXPORTS_DIR: targetExportsDir,
			DOCS_DIR: join(targetDir, "documents"),
		} as Config;
		const targetStore = createSQLiteStore(":memory:");
		const targetBus = createBus();
		const targetDocuments = createDocuments({ store: targetStore });
		const targetCollections = createCollections({
			bus: targetBus,
			documents: targetDocuments,
			store: targetStore,
		});
		const targetDocumentStates = createDocumentStates({
			bus: targetBus,
			documents: targetDocuments,
			store: targetStore,
		});
		const targetBundleExportService = createBundleExportService({
			documents: targetDocuments,
			documentRenderer: { render: async (document) => document },
			collections: targetCollections,
			store: targetStore,
			config: targetConfig,
		});
		const targetBundleImportService = createBundleImportService({
			documents: targetDocuments,
			documentStates: targetDocumentStates,
			store: targetStore,
			bus: targetBus,
			config: targetConfig,
		});
		const targetApp = express();
		targetApp.use(
			createExportRouter({
				config: targetConfig,
				documents: targetDocuments,
				bundleExportService: targetBundleExportService,
				bundleImportService: targetBundleImportService,
				pdfService: pdfService as unknown as PdfService,
			}),
		);
		const targetServer = await startTestApp(targetApp);
		try {
			expect(await targetStore.listDocumentNames()).toEqual([]);
			await targetStore.saveDoc(makeDoc("target-anchor"));
			await targetDocuments.loadAll();
			const importResponse = await fetch(
				`${targetServer.baseUrl}/api/import-maket`,
				{
					method: "POST",
					headers: { "Content-Type": "application/zip" },
					body: new Uint8Array(httpBytes),
				},
			);
			expect(importResponse.status).toBe(200);
			const imported = await targetDocuments.resolveOrLoad(collectionName);
			expect((await targetStore.listDocumentNames()).sort()).toEqual(
				[collectionName, "target-anchor"].sort(),
			);
			expect(imported?.dataModel).toBe("static");
			expect(imported?.meta.structuredWorkspace).toBeUndefined();
			expect(imported?.pages[0]?.provenance).toBeUndefined();
			expect(imported?.pages[0]?.html).toContain("Ship the release");
			expect(imported?.pages[0]?.html).toContain("Open task");
			expect(imported?.pages[0]?.html).toContain("View task");
			expect(imported?.pages[0]?.html).not.toMatch(/<button(?:\s|>)/);
			expect(imported?.pages[0]?.html).not.toMatch(/<a(?:\s|>)/);
			expect(imported?.pages[0]?.html).not.toContain("href=");
			expect(imported?.pages[0]?.html).not.toContain("tabindex=");
			expect(imported?.pages[0]?.html).not.toContain('role="button"');
			expect(imported?.pages[0]?.html).not.toContain("open-document");
			expect(imported?.pages[0]?.html).not.toContain("data-maket-document");
			expect(await targetDocumentStates.get(collectionName)).toBeNull();

			const targetTool = createMaketDocTool({
				documents: targetDocuments,
				bus: targetBus,
				store: targetStore,
				config: targetConfig,
				bundleExportService: targetBundleExportService,
				bundleImportService: targetBundleImportService,
				pageComposition: compositionFor(
					targetStore,
					targetBus,
					targetDocuments,
				),
			});
			const deleted = await targetTool.handler(
				{ action: "delete", doc: collectionName },
				NO_EXTRA,
			);
			expect(deleted.isError).toBeUndefined();
			expect(await targetDocuments.resolveOrLoad(collectionName)).toBeNull();
		} finally {
			await targetServer.close();
			await targetStore.close();
		}
	});

	it("allocates the names the engine makes around reserved item names, so items still open and an export succeeds", async () => {
		const dataSchema = {
			type: "object",
			properties: { title: { type: "string" }, id: { type: "string" } },
			required: ["title", "id"],
		};
		const representationSchema = {
			version: 1 as const,
			collections: { items: { name: "Items", identity: "/id" } },
		};
		const holder = await structuredWorkspaces.create({
			name: "Holder",
			dataSchema,
			representationSchema,
		});
		for (const [itemId, documentName] of [
			["i7", "Other — Items"],
			["i8", "Res — Other — detail template"],
		] as const)
			await structuredWorkspaces.addItem({
				workspace: holder.id,
				itemId,
				collectionId: "items",
				bindingId: "item",
				documentName,
				data: { id: itemId, title: itemId },
			});
		const oth = await structuredWorkspaces.create({
			name: "Oth",
			dataSchema,
			representationSchema,
		});
		const renamed = await structuredWorkspaces.rename(
			oth.id,
			"Other",
			oth.revision,
		);
		expect(renamed.collectionDocuments.map((d) => d.documentName)).toEqual([
			"Other — Items 2",
		]);
		const res = await structuredWorkspaces.create({
			name: "Res",
			dataSchema,
			representationSchema,
		});
		const updated = await structuredWorkspaces.updateDefinition({
			workspace: res.id,
			expectedRevision: res.revision,
			representationSchema: {
				version: 1,
				collections: { other: { name: "Other", identity: "/id" } },
			},
		});
		const templateNames = updated.templateDocuments.map((d) => d.documentName);
		expect(templateNames).not.toContain("Res — Other — detail template");
		expect(templateNames).toContain("Res — Other — detail template 2");
		expect(documents.resolve("Other — Items")).toBeNull();
		expect(documents.resolve("Res — Other — detail template")).toBeNull();

		const everything = await bundleExportService.build();
		expect(everything.ok).toBe(true);
		expect((await structuredWorkspaces.check(holder.id)).verdict).toBe("ready");
		for (const name of ["Other — Items", "Res — Other — detail template"]) {
			const opened = await structuredWorkspaces.openItem(holder.id, name);
			expect(opened?.meta.structuredWorkspace).toMatchObject({
				role: "item",
				workspaceId: holder.id,
			});
		}
	});

	it("keeps an item document the user opens and pins while an export is in flight, and its edit succeeds", async () => {
		const dataSchema = {
			type: "object",
			properties: { title: { type: "string" }, id: { type: "string" } },
			required: ["title", "id"],
		};
		const representationSchema = {
			version: 1 as const,
			collections: { items: { name: "Items", identity: "/id" } },
		};
		const workspace = await structuredWorkspaces.create({
			name: "Exp",
			dataSchema,
			representationSchema,
		});
		for (const index of [1, 2, 3])
			await structuredWorkspaces.addItem({
				workspace: workspace.id,
				itemId: `exp-${index}`,
				collectionId: "items",
				bindingId: "item",
				documentName: `Exp ${index}`,
				data: { id: `exp-${index}`, title: `Item ${index}` },
			});
		const pending = bundleExportService.build({
			names: ["Exp 1", "Exp 2", "Exp 3"],
		});
		const opened = await structuredWorkspaces.openItem(workspace.id, "Exp 2");
		expect(opened).not.toBeNull();
		await documents.pin("Exp 2");

		const result = await pending;

		expect(result.ok).toBe(true);
		expect(documents.resolve("Exp 2")).toBe(opened);
		expect(documents.resolve("Exp 2")?.pinnedAt).toBeTruthy();
		expect(await store.loadOne("Exp 2")).not.toBeNull();
		expect(documents.resolve("Exp 1")).toBeNull();
		expect(documents.resolve("Exp 3")).toBeNull();
		const mutations = createDocumentStateMutations({
			store,
			documents,
			documentStates,
			structuredWorkspaces,
		});
		const revision = await mutations.update("Exp 2", 1, {
			id: "exp-2",
			title: "Edited",
		});
		expect(revision).toMatchObject({ revision: 2, data: { title: "Edited" } });
		expect(documents.resolve("Exp 2")?.pinnedAt).toBeTruthy();
		expect(
			(await structuredWorkspaces.getItem(workspace.id, "exp-2"))?.data,
		).toEqual({
			id: "exp-2",
			title: "Edited",
		});
	});

	it("rolls back database, cache, events and newly created assets if the import cannot commit", async () => {
		const keep = join(config.ASSETS_DIR, "keep.png");
		const added = join(config.ASSETS_DIR, "added.png");
		writeFileSync(keep, Buffer.from("local asset"));
		const bytes = await encodeBundleV2(
			[makeDoc("rollback-document")],
			[],
			[],
			[
				{ relPath: "keep.png", bytes: Buffer.from("replacement") },
				{ relPath: "added.png", bytes: Buffer.from("new asset") },
			],
		);
		const transaction = store.transaction.bind(store);
		const failure = vi.spyOn(store, "transaction").mockImplementation(
			async (operation) =>
				await transaction(async () => {
					await operation();
					throw new Error("Simulated commit failure");
				}),
		);
		const created = vi.fn();
		bus.on("document:created", created);
		const response = await fetch(`${baseUrl}/api/import-maket`, {
			method: "POST",
			headers: { "Content-Type": "application/zip" },
			body: new Uint8Array(bytes),
		});
		expect(response.status).toBe(500);
		expect(await store.loadOne("rollback-document")).toBeNull();
		expect(await documents.resolveOrLoad("rollback-document")).toBeNull();
		expect(existsSync(added)).toBe(false);
		expect(readFileSync(keep).toString()).toBe("local asset");
		expect(created).not.toHaveBeenCalled();
		failure.mockRestore();
		const retry = await fetch(`${baseUrl}/api/import-maket`, {
			method: "POST",
			headers: { "Content-Type": "application/zip" },
			body: new Uint8Array(bytes),
		});
		expect(retry.status).toBe(200);
		expect(await store.loadOne("rollback-document")).not.toBeNull();
		expect(readFileSync(added).toString()).toBe("new asset");
		expect(readFileSync(keep).toString()).toBe("local asset");
	});

	it("roundtrips an incomplete Workspace through HTTP without requiring a collection", async () => {
		await structuredWorkspaces.create({
			name: "Draft",
			allowIncomplete: true,
			dataSchema: { properties: { id: { type: "string" } }, required: ["id"] },
			representationSchema: { version: 1, collections: {} },
		});
		const exported = await fetch(`${baseUrl}/api/export-maket`);
		expect(exported.status).toBe(200);
		const imported = await fetch(`${baseUrl}/api/import-maket`, {
			method: "POST",
			headers: { "Content-Type": "application/zip" },
			body: new Uint8Array(await exported.arrayBuffer()),
		});
		expect(imported.status).toBe(200);
		expect(
			(await structuredWorkspaces.get("Draft (imported)"))?.integrity.status,
		).toBe("incomplete");
	});

	it("produces the same complete bundle through HTTP and MCP", async () => {
		const living = makeDoc("living-poster");
		const livingPage = living.pages[0];
		if (!livingPage) throw new Error("Expected living document page");
		livingPage.html = '<img src="/assets/logo.png"><h1>{{ state.title }}</h1>';

		const collectionDocument = makeDoc("client-poster");
		const collectionPage = collectionDocument.pages[0];
		if (!collectionPage) throw new Error("Expected collection document page");
		collectionDocument.dataModel = "collection";
		collectionPage.collection = { name: "clients" };
		collectionPage.html = "<h1>{{ client_name }}</h1>";

		const collection = makeCollection();
		await store.saveDoc(living);
		await store.saveDoc(collectionDocument);
		await store.saveCharte({
			name: "brand",
			tokens: { color: { primary: "#123456" } },
		});
		await store.saveCollection(collection);
		writeFileSync(join(config.ASSETS_DIR, "logo.png"), Buffer.from("logo"));
		await documents.loadAll();
		await documentStates.initialize(
			"living-poster",
			{
				type: "object",
				properties: { title: { type: "string" } },
				required: ["title"],
			},
			{ title: "Current" },
		);

		const httpResponse = await fetch(
			`${baseUrl}/api/export-maket?names=living-poster,client-poster`,
		);
		expect(httpResponse.status).toBe(200);
		const httpBundle = await decodeBundle(
			Buffer.from(await httpResponse.arrayBuffer()),
		);

		const tool = createMaketDocTool({
			documents,
			bus,
			store,
			config,
			bundleExportService,
			bundleImportService,
			pageComposition: compositionFor(store, bus, documents),
		});
		const mcpResponse = await tool.handler(
			{
				action: "export",
				docs: ["living-poster", "client-poster"],
				output: "mcp-parity",
			},
			NO_EXTRA,
		);
		expect(mcpResponse.isError).toBeUndefined();
		const mcpText = (mcpResponse.content[0] as { text: string }).text;
		const mcpPath = mcpText.match(/→ (\S+\.maket)/)?.[1];
		expect(mcpPath).toBeDefined();
		const mcpBundle = await decodeBundle(readFileSync(mcpPath as string));

		const { exportedAt: _httpExportedAt, ...httpPortableContent } = httpBundle;
		const { exportedAt: _mcpExportedAt, ...mcpPortableContent } = mcpBundle;
		expect(mcpPortableContent).toEqual(httpPortableContent);
		expect(mcpBundle.documents).toHaveLength(2);
		expect(mcpBundle.chartes).toHaveLength(1);
		expect(mcpBundle.collections).toEqual([collection]);
		expect(mcpBundle.documentStates).toEqual([
			expect.objectContaining({
				documentId: living.id,
				data: { title: "Current" },
			}),
		]);
		expect(mcpBundle.assets).toEqual([
			{ relPath: "logo.png", bytes: Buffer.from("logo") },
		]);

		const importResponse = await fetch(`${baseUrl}/api/import-maket`, {
			method: "POST",
			headers: { "Content-Type": "application/zip" },
			body: new Uint8Array(readFileSync(mcpPath as string)),
		});
		expect(importResponse.status).toBe(200);
		expect(await importResponse.json()).toEqual(
			expect.objectContaining({
				chartesSkipped: ["brand"],
				collectionsSkipped: ["clients"],
				assetsWritten: 0,
				assetsSkipped: 1,
				statesImported: 1,
			}),
		);
		expect(readFileSync(join(config.ASSETS_DIR, "logo.png"), "utf8")).toBe(
			"logo",
		);

		const structureOnlyResponse = await tool.handler(
			{
				action: "export",
				docs: ["living-poster", "client-poster"],
				output: "mcp-structure-only",
				include_assets: false,
			},
			NO_EXTRA,
		);
		const structureOnlyText = (
			structureOnlyResponse.content[0] as { text: string }
		).text;
		const structureOnlyPath = structureOnlyText.match(/→ (\S+\.maket)/)?.[1];
		expect(structureOnlyPath).toBeDefined();
		const structureOnlyBundle = await decodeBundle(
			readFileSync(structureOnlyPath as string),
		);
		expect(structureOnlyBundle.assets).toEqual([]);
	});

	it("maps a missing export document at both public boundaries", async () => {
		const httpResponse = await fetch(
			`${baseUrl}/api/export-maket?name=missing`,
		);
		expect(httpResponse.status).toBe(404);
		expect(await httpResponse.json()).toEqual({
			error: "Documents not found: missing",
		});

		const tool = createMaketDocTool({
			documents,
			bus,
			store,
			config,
			bundleExportService,
			bundleImportService,
			pageComposition: compositionFor(store, bus, documents),
		});
		const mcpResponse = await tool.handler(
			{ action: "export", doc: "missing" },
			NO_EXTRA,
		);
		expect(mcpResponse.isError).toBe(true);
		expect((mcpResponse.content[0] as { text: string }).text).toBe(
			"Documents not found: missing",
		);
	});

	it("POST /api/import-maket rejects garbage payloads", async () => {
		const res = await fetch(`${baseUrl}/api/import-maket`, {
			method: "POST",
			headers: { "Content-Type": "application/gzip" },
			body: new Uint8Array(Buffer.from("not a gzip")),
		});
		expect(res.status).toBe(400);
		expect((await res.json()) as { error: string }).toHaveProperty("error");
	});

	it("POST /api/import-maket imports a frozen Maket 1.2 v1 bundle", async () => {
		const response = await fetch(`${baseUrl}/api/import-maket`, {
			method: "POST",
			headers: { "Content-Type": "application/gzip" },
			body: new Uint8Array(HISTORICAL_V1_BUNDLE),
		});

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual(
			expect.objectContaining({
				version: 1,
				documents: ["legacy-poster"],
				chartesAdded: ["legacy-brand"],
			}),
		);
		expect(await documents.resolveOrLoad("legacy-poster")).toEqual(
			expect.objectContaining({ name: "legacy-poster", category: "archive" }),
		);
	});

	it("POST /api/import-maket reports charte persistence failures", async () => {
		const saveCharte = vi
			.spyOn(store, "saveCharte")
			.mockImplementationOnce(() => {
				throw new Error("charte database is read-only");
			});
		const bundle = encodeBundleV1(
			[makeDoc("charte-import")],
			[{ name: "imported-brand", tokens: {} }],
		);

		const response = await fetch(`${baseUrl}/api/import-maket`, {
			method: "POST",
			headers: { "Content-Type": "application/gzip" },
			body: new Uint8Array(bundle),
		});

		expect(response.status).toBe(500);
		expect(await response.json()).toEqual({
			error:
				'Could not import charte "imported-brand": charte database is read-only',
		});
		saveCharte.mockRestore();
	});

	it("POST /api/import-maket reports collection persistence failures", async () => {
		const saveCollection = vi
			.spyOn(store, "saveCollection")
			.mockImplementationOnce(() => {
				throw new Error("collection database is read-only");
			});
		const bundle = await encodeBundleV2(
			[makeDoc("collection-import")],
			[],
			[makeCollection()],
			[],
		);

		const response = await fetch(`${baseUrl}/api/import-maket`, {
			method: "POST",
			headers: { "Content-Type": "application/zip" },
			body: new Uint8Array(bundle),
		});

		expect(response.status).toBe(500);
		expect(await response.json()).toEqual({
			error:
				'Could not import collection "clients": collection database is read-only',
		});
		saveCollection.mockRestore();
	});

	it("GET /api/export-maket with no docs 400s on an empty workspace", async () => {
		const res = await fetch(`${baseUrl}/api/export-maket`);
		expect(res.status).toBe(400);
	});

	it("GET /api/export-maket?names=a,b exports multiple docs", async () => {
		await store.saveDoc(makeDoc("a"));
		await store.saveDoc(makeDoc("b"));
		await store.saveCharte({ name: "brand", tokens: {} });
		await documents.loadAll();

		const res = await fetch(`${baseUrl}/api/export-maket?names=a,b`);
		expect(res.status).toBe(200);
		const buf = Buffer.from(await res.arrayBuffer());
		expect(buf.length).toBeGreaterThan(20);
		// Round-trip by re-importing into a fresh workspace
		const store2 = createSQLiteStore(":memory:");
		const documents2 = createDocuments({ store: store2 });
		const bus2 = createBus();
		const documentStates2 = createDocumentStates({
			bus: bus2,
			documents: documents2,
			store: store2,
		});
		const collections2 = createCollections({
			bus: bus2,
			documents: documents2,
			store: store2,
		});
		const pdfService2 = {
			render: async () => ({ buffer: Buffer.alloc(0), pageCount: 0 }),
		} as unknown as PdfService;
		const config2 = {
			DATA_DIR: "/tmp",
			ASSETS_DIR: "/tmp/maket-test-assets-2",
			EXPORTS_DIR: "/tmp/maket-test-exports-2",
			DOCS_DIR: "/tmp/maket-test-docs-2",
		} as never;
		const app2 = express();
		app2.use(
			createExportRouter({
				config: config2,
				documents: documents2,
				bundleExportService: createBundleExportService({
					documents: documents2,
					documentRenderer: { render: async (document) => document },
					collections: collections2,
					store: store2,
					config: config2,
				}),
				bundleImportService: createBundleImportService({
					documents: documents2,
					documentStates: documentStates2,
					store: store2,
					bus: bus2,
					config: config2,
				}),
				pdfService: pdfService2,
			}),
		);
		const { baseUrl: baseUrl2, close: close2 } = await startTestApp(app2);
		const importRes = await fetch(`${baseUrl2}/api/import-maket`, {
			method: "POST",
			headers: { "Content-Type": "application/gzip" },
			body: new Uint8Array(buf),
		});
		expect(importRes.status).toBe(200);
		const json = (await importRes.json()) as {
			documents: string[];
			chartesAdded: string[];
		};
		expect(json.documents.sort()).toEqual(["a", "b"]);
		expect(json.chartesAdded).toEqual(["brand"]);
		await close2();
		await store2.close();
	});

	it("rejects browser requests with a non-loopback Referer", async () => {
		await store.saveDoc(makeDoc("poster"));
		await documents.loadAll();

		const res = await fetch(`${baseUrl}/api/export-maket?name=poster`, {
			headers: { Referer: "https://evil.example/" },
		});

		expect(res.status).toBe(403);
	});

	it("GET /print renders HTML with the auto-print script", async () => {
		await store.saveDoc(makeDoc("poster"));
		await documents.loadAll();

		const res = await fetch(`${baseUrl}/print?name=poster`);

		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toContain("text/html");
		const html = await res.text();
		expect(html).toContain('<script src="/print-autostart.js"></script>');
		expect(html).not.toMatch(/<script>[^<]*window\.print/);

		const script = await fetch(`${baseUrl}/print-autostart.js`);
		expect(script.status).toBe(200);
		expect(script.headers.get("content-type")).toContain(
			"application/javascript",
		);
		expect(await script.text()).toContain("window.print()");
		expect(html).toContain('data-id="e0"');
		expect(html).toContain("poster");
	});

	it("GET /print lets Electron own the native print dialog", async () => {
		await store.saveDoc(makeDoc("poster"));
		await documents.loadAll();

		const res = await fetch(`${baseUrl}/print?name=poster&auto_print=false`);
		const html = await res.text();

		expect(res.status).toBe(200);
		expect(html).not.toContain("window.print()");
	});

	it("GET /print follows the selected collection row", async () => {
		const doc = makeDoc("poster");
		const page = doc.pages[0];
		if (!page) throw new Error("Expected fixture page");
		page.collection = { name: "clients" };
		doc.dataModel = "collection";
		page.html = '<div data-id="e0">{{ client_name }}</div>';
		await store.saveDoc(doc);
		await store.saveCollection(makeCollection());
		await documents.loadAll();
		const selection = encodeURIComponent(
			JSON.stringify({
				clients: { mode: "rendered", memberId: "member_2" },
			}),
		);

		const res = await fetch(
			`${baseUrl}/print?name=poster&collection_preview=${selection}`,
		);

		expect(res.status).toBe(200);
		const html = await res.text();
		expect(html).toContain("Globex");
		expect(html).not.toContain("Acme");
		expect(html).not.toContain("{{ client_name }}");
	});

	it("GET /print follows the all rows collection mode", async () => {
		const doc = makeDoc("poster");
		const page = doc.pages[0];
		if (!page) throw new Error("Expected fixture page");
		page.collection = { name: "clients" };
		doc.dataModel = "collection";
		page.html = '<div data-id="e0">{{ client_name }}</div>';
		await store.saveDoc(doc);
		await store.saveCollection(makeCollection());
		await documents.loadAll();
		const selection = encodeURIComponent(
			JSON.stringify({
				clients: { mode: "all", memberId: "member_2" },
			}),
		);

		const res = await fetch(
			`${baseUrl}/print?name=poster&collection_preview=${selection}`,
		);

		expect(res.status).toBe(200);
		const html = await res.text();
		expect(html).toContain("Acme");
		expect(html).toContain("Globex");
	});

	it("GET /print renders the current document-state snapshot without collection expansion", async () => {
		const doc = makeDoc("living-checklist");
		const page = doc.pages[0];
		if (!page) throw new Error("Expected fixture page");
		page.html =
			'<div data-id="e0">{{ state.title }} — {{ state.status }}</div><input type="text" data-maket-bind="state.title"><select data-maket-bind="state.status"><option value="open">Ouvert</option><option value="complete">Terminé</option></select><label><input type="checkbox" data-maket-bind="state.done"> Done</label>';
		await store.saveDoc(doc);
		await documents.loadAll();
		await documentStates.initialize(
			"living-checklist",
			{
				type: "object",
				properties: {
					title: { type: "string" },
					status: { type: "string", enum: ["open", "complete"] },
					done: { type: "boolean" },
				},
				required: ["title", "status", "done"],
			},
			{ title: "Site audit", status: "open", done: false },
		);
		await documentStates.update("living-checklist", 1, {
			title: "Site audit",
			status: "complete",
			done: true,
		});

		const res = await fetch(`${baseUrl}/print?name=living-checklist`);

		expect(res.status).toBe(200);
		const html = await res.text();
		expect(html).toContain("Site audit — complete");
		expect(html).toContain('data-maket-path="/done"');
		expect(html).toMatch(/<input[^>]* checked/);
		expect(html).toMatch(
			/<input[^>]*type="text"[^>]*data-maket-path="\/title"[^>]*value="Site audit"/,
		);
		expect(html).toContain(
			'<option value="complete" selected>Terminé</option>',
		);
		expect(html).not.toContain('<option value="open" selected>Ouvert</option>');
		expect(html).not.toContain("{{ state.");
		expect(page.html).toContain('data-maket-bind="state.done"');
		expect(page.html).not.toContain("data-maket-path");
		expect(page.html).not.toContain("data-maket-type");
		expect((html.match(/<maket-render-page/g) ?? []).length).toBe(1);
	});

	it("GET /print draws state-driven SVG geometry from the current snapshot", async () => {
		const doc = makeDoc("living-bars");
		const page = doc.pages[0];
		if (!page) throw new Error("Expected fixture page");
		page.html =
			'<svg data-id="chart" viewBox="0 0 100 10"><rect data-id="bar" height="10" width="{{ state.value }}"/></svg><div data-id="gauge" style="width: {{ state.value }}%; opacity: {{ state.ratio }}"></div>';
		await store.saveDoc(doc);
		await documents.loadAll();
		await documentStates.initialize(
			"living-bars",
			{
				type: "object",
				properties: {
					value: { type: "number" },
					ratio: { type: "number" },
				},
				required: ["value", "ratio"],
			},
			{ value: 20, ratio: 0.5 },
		);
		await documentStates.update("living-bars", 1, { value: 64, ratio: 1 });

		const res = await fetch(`${baseUrl}/print?name=living-bars`);

		expect(res.status).toBe(200);
		const html = await res.text();
		expect(html).toContain('<rect data-id="bar" height="10" width="64"');
		expect(html).toContain('style="width: 64%; opacity: 1"');
		expect(html).not.toContain("{{ state.");
	});

	it("GET /api/export-pdf streams the rendered PDF with the default quality", async () => {
		await store.saveDoc(makeDoc("poster"));
		await documents.loadAll();

		const res = await fetch(`${baseUrl}/api/export-pdf?name=poster`);

		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toBe("application/pdf");
		expect(res.headers.get("content-disposition")).toContain("poster.pdf");
		expect(pdfService.render).toHaveBeenCalledWith(
			expect.objectContaining({ name: "poster" }),
			"print",
		);
		expect(Buffer.from(await res.arrayBuffer()).toString("utf-8")).toBe(
			"%PDF-test",
		);
	});

	it("GET /api/export-pdf returns 500 when rendering fails", async () => {
		await store.saveDoc(makeDoc("poster"));
		await documents.loadAll();
		pdfService.render.mockRejectedValueOnce(new Error("pdf failed"));

		const res = await fetch(`${baseUrl}/api/export-pdf?name=poster`);

		expect(res.status).toBe(500);
		expect(await res.json()).toEqual({ error: "pdf failed" });
	});

	it("POST /api/import-maket strips active HTML from imported pages", async () => {
		const unsafe = createDocument({
			name: "unsafe",
			canvas: {
				format: "A4",
				orientation: "portrait",
				w: 210,
				h: 297,
				bg: "#fff",
			},
			pages: [
				{
					name: "P1",
					elements: [],
					html: `<div data-id="safe">ok</div><img data-id="img" src="javascript:alert(1)" onerror="alert(1)"><script>alert(1)</script>`,
				},
			],
		});
		const buf = encodeBundleV1([unsafe], []);

		const res = await fetch(`${baseUrl}/api/import-maket`, {
			method: "POST",
			headers: { "Content-Type": "application/gzip" },
			body: new Uint8Array(buf),
		});

		expect(res.status).toBe(200);
		const saved = await documents.resolveOrLoad("unsafe");
		expect(saved?.pages[0]?.html).toContain(`data-id="safe">ok</div>`);
		expect(saved?.pages[0]?.html).not.toContain("<script");
		expect(saved?.pages[0]?.html).not.toContain("onerror=");
		expect(saved?.pages[0]?.html).not.toContain("javascript:");
	});
});

function structuredWorkspacesWithSources(
	deps: Omit<StructuredWorkspacesDeps, "itemSources" | "itemWindows">,
): StructuredWorkspaces {
	const itemSources = createItemSources(deps);
	const itemWindows = createItemWindows({ ...deps, itemSources });
	const workspaces = createStructuredWorkspaces({
		...deps,
		itemSources,
		itemWindows,
	});
	return workspaces;
}

function compositionFor(
	store: Parameters<typeof createPageComposition>[0]["store"],
	bus: Parameters<typeof createPageComposition>[0]["bus"],
	documents: Parameters<typeof createPageComposition>[0]["documents"],
) {
	return createPageComposition({
		assets: { exists: () => true },
		bus,
		documentRenderer: { render: async (doc) => doc },
		documents,
		store,
	});
}
