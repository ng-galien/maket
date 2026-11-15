import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	BLANK_PAGE_HTML,
	DEFAULT_SETTINGS,
	type Settings,
} from "@maket/shared";
import { createDocument, type Document } from "@maket/store";
import { createSQLiteStore } from "@maket/store-sqlite";
import { describe, expect, it, vi } from "vitest";
import { onboardingDocumentName } from "../lib/onboarding-document.js";
import { registerServerEvents } from "../server-events.js";
import { createAnnotations } from "./annotations.js";
import { createAssetsService } from "./assets.js";
import { createBus } from "./bus.js";
import { createCollectionCursors } from "./collection-cursor.js";
import { createCollections } from "./collections.js";
import type { DocumentRenderer } from "./document-renderer.js";
import { createDocumentStateMutations } from "./document-state-mutations.js";
import { createDocumentStates } from "./document-states.js";
import { createDocuments } from "./documents.js";
import { createItemSources } from "./item-sources/item-sources.js";
import { createItemWindows, type ItemWindows } from "./item-windows.js";
import type { SettingsService } from "./settings.js";
import {
	createStructuredWorkspaces,
	type StructuredWorkspaces,
	type StructuredWorkspacesDeps,
} from "./structured-workspaces.js";
import { createWsHandler } from "./ws-handler/index.js";
import { createWsRegistry } from "./ws-registry.js";

function makeDoc(name: string, category = "general") {
	return createDocument({
		name,
		category,
		canvas: {
			format: "A4",
			orientation: "portrait",
			w: 210,
			h: 297,
			bg: "#fff",
		},
	});
}

it("admits boolean responsive metadata and keeps template-only and projection guards on WS", () => {
	const { store, documents, handler, dispose } = fixture();
	const plain = makeDoc("responsive plain");
	const template = makeDoc("responsive template");
	template.meta.structuredWorkspace = {
		role: "template",
		workspaceId: "responsive",
		templateRoles: [],
	};
	const projection = makeDoc("responsive projection");
	projection.meta.structuredWorkspace = {
		role: "collection",
		workspaceId: "responsive",
		collectionId: "items",
	};
	for (const doc of [plain, template, projection]) store.saveDoc(doc);
	documents.loadAll();
	handler(
		{ type: "update_meta", docName: plain.name, responsive: true },
		STUB_WS,
	);
	expect(store.loadOne(plain.name)?.meta.responsive).toBe(true);
	handler(
		{ type: "update_meta", docName: template.name, responsive: true },
		STUB_WS,
	);
	expect(store.loadOne(template.name)?.meta.responsive).toBe(true);
	handler(
		{
			type: "update_meta",
			docName: template.name,
			responsive: false,
			rating: 5,
		},
		STUB_WS,
	);
	expect(store.loadOne(template.name)?.meta.responsive).toBe(true);
	handler(
		{ type: "update_meta", docName: projection.name, responsive: true },
		STUB_WS,
	);
	expect(store.loadOne(projection.name)?.meta.responsive).toBeUndefined();
	handler(
		{ type: "update_meta", docName: plain.name, responsive: "yes" } as never,
		STUB_WS,
	);
	expect(store.loadOne(plain.name)?.meta.responsive).toBe(true);
	dispose();
});

function settingsStub(): SettingsService {
	let current: Settings = { ...DEFAULT_SETTINGS };
	return {
		get: () => current,
		patch: (partial) => {
			current = { ...current, ...partial };
			return current;
		},
	};
}

function rendererStub(
	render: (doc: Document) => Document = (doc) => doc,
): DocumentRenderer {
	return {
		render,
		renderSettled: async (doc) => render(doc),
		stateView: () => null,
		statePages: () => ({ pages: [] }),
	};
}

function fixture(opts: { documentRenderer?: DocumentRenderer } = {}) {
	const store = createSQLiteStore(":memory:");
	const bus = createBus();
	const documents = createDocuments({ store });
	const documentStates = createDocumentStates({ store, documents, bus });
	const structuredWorkspaces = structuredWorkspacesWithSources({
		bus,
		documents,
		documentStates,
		store,
	});
	const documentStateMutations = createDocumentStateMutations({
		store,
		documents,
		documentStates,
		structuredWorkspaces,
	});
	const pending = createAnnotations({ bus, store });
	const wsRegistry = createWsRegistry();
	const documentRenderer = opts.documentRenderer ?? rendererStub();
	const assetsDir = mkdtempSync(join(tmpdir(), "maket-ws-assets-"));
	const assets = createAssetsService({ assetsDir });
	const handler = createWsHandler({
		assets,
		bus,
		documentRenderer,
		documentStateMutations,
		documentStates,
		documents,
		itemWindows: windowsOf(structuredWorkspaces),
		pending,
		settings: settingsStub(),
		store,
		structuredWorkspaces,
		wsRegistry,
	});
	return {
		store,
		bus,
		documents,
		documentStates,
		documentStateMutations,
		pending,
		documentRenderer,
		structuredWorkspaces,
		handler,
		wsRegistry,
		assetsDir,
		dispose: () => {
			store.close();
			rmSync(assetsDir, { recursive: true, force: true });
		},
	};
}

const STUB_WS: any = { readyState: 1, send() {} };

/** Let an asynchronous `state_patch` answer settle. */
function settled(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, 0));
}

describe("ws-handler — viewer and optional form boundaries", () => {
	it("refuses viewer mutation commands while allowing document loading", () => {
		const f = fixture();
		const ws = { readyState: 1, send: vi.fn() } as any;
		try {
			const document = makeDoc("Viewer document");
			f.documents.all().set(document.name, document);
			f.documents.persist(document.name);
			f.wsRegistry.add(ws, { viewer: true });
			f.handler(
				{ type: "rename_document", name: document.name, newName: "Mutated" },
				ws,
			);
			f.handler({ type: "delete_document", name: document.name }, ws);
			f.handler({ type: "settings_set", settings: { language: "fr" } }, ws);
			expect(f.store.loadOne(document.name)).not.toBeNull();
			expect(f.store.loadOne("Mutated")).toBeNull();
			f.handler({ type: "load_document", name: document.name }, ws);
			expect(ws.send).toHaveBeenCalledWith(
				expect.stringContaining('"type":"state"'),
			);
		} finally {
			f.dispose();
		}
	});
	it("adds an absent optional field through the bound live form endpoint", async () => {
		const f = fixture();
		const ws = { send: vi.fn() } as any;
		try {
			const document = makeDoc("Optional form");
			const formPage = document.pages[0];
			if (!formPage) throw new Error("Expected form page");
			formPage.jsonForms = {};
			f.documents.all().set(document.name, document);
			f.documents.persist(document.name);
			f.documentStates.initialize(
				document.name,
				{ type: "object", properties: { title: { type: "string" } } },
				{},
			);
			f.handler(
				{
					type: "state_patch",
					requestId: "optional",
					docName: document.name,
					expectedRevision: 1,
					operation: { op: "add", path: "/title", value: "New title" },
				},
				ws,
			);
			await settled();
			expect(f.documentStates.get(document.name)?.current.data).toEqual({
				title: "New title",
			});
			expect(ws.send).toHaveBeenCalledWith(
				expect.stringContaining('"ok":true'),
			);
			f.handler(
				{
					type: "state_patch",
					requestId: "overwrite",
					docName: document.name,
					expectedRevision: 2,
					operation: { op: "add", path: "/title", value: "Overwrite" },
				},
				ws,
			);
			await settled();
			expect(f.documentStates.get(document.name)?.current.data).toEqual({
				title: "New title",
			});
		} finally {
			f.dispose();
		}
	});
});

describe("ws-handler — collection window queries", () => {
	it("answers a typed refusal for a deleted workspace or collection and an empty result for an empty in-list", async () => {
		const f = fixture();
		try {
			const workspace = f.structuredWorkspaces.create({
				name: "Queries",
				dataSchema: {
					type: "object",
					properties: { id: { type: "string" }, title: { type: "string" } },
					required: ["id", "title"],
				},
				representationSchema: {
					collections: { items: { name: "Items", identity: "/id" } },
				},
			});
			await f.structuredWorkspaces.addItem({
				workspace: workspace.id,
				itemId: "one",
				collectionId: "items",
				bindingId: "item",
				documentName: "Query one",
				data: { id: "one", title: "One" },
			});
			const toasts: Array<{ key: string; params?: unknown }> = [];
			f.bus.on("toast", (toast) => toasts.push(toast));
			const windows: unknown[] = [];
			f.bus.on("structured-workspace:window-changed", (change) =>
				windows.push(change),
			);
			const query = (
				workspaceId: string,
				collectionId: string,
				extra: object = {},
			) =>
				f.handler(
					{
						type: "structured_collection_query",
						workspaceId,
						collectionId,
						...extra,
					} as never,
					STUB_WS,
				);
			query(workspace.id, "items", {
				filters: [{ field: "/title", op: "in", value: [] }],
			});
			expect(toasts).toEqual([]);
			expect(windows).toHaveLength(1);
			query(workspace.id, "gone");
			f.structuredWorkspaces.delete(workspace.id);
			query(workspace.id, "items");
			expect(toasts).toEqual([
				expect.objectContaining({
					key: "toast_structured_query_refused",
					params: expect.objectContaining({ code: "unknown_collection" }),
				}),
				expect.objectContaining({
					key: "toast_structured_query_refused",
					params: expect.objectContaining({ code: "unknown_workspace" }),
				}),
			]);
		} finally {
			f.dispose();
		}
	});
});

describe("ws-handler — document pins", () => {
	it("pins and unpins from a writable client and broadcasts the pin to editors only", () => {
		const f = fixture();
		try {
			f.store.saveDoc(makeDoc("synthesis"));
			f.documents.loadAll();
			const updatedAt = f.store.listTimestamps().get("synthesis");
			registerServerEvents({
				bus: f.bus,
				collections: createCollections({
					bus: f.bus,
					documents: f.documents,
					store: f.store,
				}),
				collectionCursors: createCollectionCursors({
					bus: f.bus,
					documents: f.documents,
					store: f.store,
				}),
				documents: f.documents,
				documentRenderer: f.documentRenderer,
				itemWindows: {} as never,
				mermaidDiagrams: {
					refreshCharte: () => ({ docNames: [], errors: [] }),
					refreshDocument: () => ({ docNames: [], errors: [] }),
				},
				structuredWorkspaces: { listViews: () => [] } as never,
				wsRegistry: f.wsRegistry,
				pending: f.pending,
			});
			const editor = { readyState: 1, send: vi.fn() };
			const viewer = { readyState: 1, send: vi.fn() };
			f.wsRegistry.add(editor);
			f.wsRegistry.add(viewer, { viewer: true });

			f.handler(
				{ type: "pin_document", name: "synthesis", pinned: true },
				viewer as never,
			);
			expect(f.store.loadOne("synthesis")?.pinnedAt).toBeNull();

			f.handler(
				{ type: "pin_document", name: "synthesis", pinned: true },
				editor as never,
			);
			const pinnedAt = f.store.loadOne("synthesis")?.pinnedAt;
			expect(pinnedAt).toEqual(expect.any(String));
			expect(f.documents.list()).toEqual([
				expect.objectContaining({ name: "synthesis", pinnedAt }),
			]);
			expect(f.store.listTimestamps().get("synthesis")).toBe(updatedAt);
			expect(editor.send).toHaveBeenLastCalledWith(
				JSON.stringify({ type: "doc_pinned", name: "synthesis", pinnedAt }),
			);

			f.handler(
				{ type: "pin_document", name: "synthesis", pinned: false },
				editor as never,
			);
			expect(f.store.loadOne("synthesis")?.pinnedAt).toBeNull();
			expect(editor.send).toHaveBeenLastCalledWith(
				JSON.stringify({
					type: "doc_pinned",
					name: "synthesis",
					pinnedAt: null,
				}),
			);
			expect(editor.send).toHaveBeenCalledTimes(2);
			expect(viewer.send).not.toHaveBeenCalled();
		} finally {
			f.dispose();
		}
	});
});

describe("ws-handler — annotation persistence acknowledgement", () => {
	it("correlates successful writes and reports rejected writes to the browser", () => {
		const { store, documents, pending, handler, dispose } = fixture();
		store.saveDoc(makeDoc("annotated"));
		documents.loadAll();
		const ws = { readyState: 1, send: vi.fn() } as any;

		handler(
			{
				type: "annotation_create",
				requestId: "create-ok",
				annotation: {
					id: "annotation-ok",
					docName: "annotated",
					type: "note",
					text: "Persist me",
					ts: 1,
				},
			},
			ws,
		);
		handler(
			{
				type: "annotation_create",
				requestId: "create-rejected",
				annotation: {
					id: "annotation-rejected",
					docName: "missing",
					type: "note",
					text: "Keep this draft",
					ts: 2,
				},
			},
			ws,
		);

		expect(pending.all()).toEqual([
			expect.objectContaining({ id: "annotation-ok", text: "Persist me" }),
		]);
		expect(
			ws.send.mock.calls.map(([payload]: [string]) => JSON.parse(payload)),
		).toEqual([
			{
				type: "annotation_create_result",
				requestId: "create-ok",
				ok: true,
			},
			{
				type: "annotation_create_result",
				requestId: "create-rejected",
				ok: false,
				message: {
					key: "msg_document_not_found",
					params: { name: "missing" },
				},
			},
		]);
		dispose();
	});
});

describe("ws-handler — annotation edit and removal", () => {
	it("edits a pending note, reports refusals, and announces each change with a server toast", () => {
		const { store, documents, pending, handler, bus, dispose } = fixture();
		store.saveDoc(makeDoc("annotated"));
		documents.loadAll();
		const toasts: unknown[] = [];
		bus.on("toast", (toast) => toasts.push(toast));
		const ws = { readyState: 1, send: vi.fn() } as any;
		pending.create({
			id: "note",
			docName: "annotated",
			type: "note",
			text: "First wording",
			ts: 1,
		});

		handler(
			{
				type: "annotation_edit",
				requestId: "edit-ok",
				id: "note",
				text: "Second wording",
			},
			ws,
		);
		expect(pending.all()).toEqual([
			expect.objectContaining({
				id: "note",
				text: "Second wording",
				edited: true,
				editedAt: expect.any(Number),
			}),
		]);

		handler({ type: "annotation_remove", id: "note" }, ws);
		handler({ type: "annotation_remove", id: "note" }, ws);
		handler(
			{
				type: "annotation_edit",
				requestId: "edit-late",
				id: "note",
				text: "Third wording",
			},
			ws,
		);

		expect(pending.all()).toEqual([]);
		expect(
			ws.send.mock.calls.map(([payload]: [string]) => JSON.parse(payload)),
		).toEqual([
			{ type: "annotation_edit_result", requestId: "edit-ok", ok: true },
			{
				type: "annotation_edit_result",
				requestId: "edit-late",
				ok: false,
				message: { key: "msg_annotation_not_found" },
			},
		]);
		expect(toasts).toEqual([
			{ key: "toast_message_edited", level: "success" },
			{ key: "toast_message_deleted", level: "info" },
		]);
		dispose();
	});
});

describe("ws-handler — living document state", () => {
	it("rejects collection projection writes and aggregate-invalid item writes without revisions", async () => {
		const { store, documents, documentStates, handler, dispose } = fixture();
		const collection = makeDoc("Delivery — Backlog");
		collection.meta.structuredWorkspace = {
			role: "collection",
			workspaceId: "workspace-1",
			collectionId: "backlog",
		};
		const item = makeDoc("Ship");
		item.meta.structuredWorkspace = {
			role: "item",
			workspaceId: "workspace-1",
			collectionId: "backlog",
			itemId: "task-1",
			bindingId: "task",
		};
		const itemPage = item.pages[0];
		if (!itemPage) throw new Error("Fixture page missing.");
		itemPage.html = '<input type="text" data-maket-bind="state.kind">';
		for (const document of [collection, item]) store.saveDoc(document);
		documents.loadAll();
		store.createStructuredWorkspace({
			id: "workspace-1",
			name: "Delivery",
			dataSchema: {
				type: "object",
				properties: {
					kind: { const: "task" },
					title: { type: "string" },
				},
				required: ["kind", "title"],
				additionalProperties: false,
			},
			representationSchema: {
				version: 1,
				collections: {
					backlog: {
						name: "Backlog",
						collectionTemplateDocumentId: "collection-template",
						bindings: {
							task: {
								schemaPath: "",
								detailTemplateDocumentId: "detail-template",
							},
						},
					},
				},
			},
		});
		store.addStructuredWorkspaceItem("workspace-1", {
			id: "task-1",
			collectionId: "backlog",
			bindingId: "task",
			documentId: item.id,
			documentName: item.name,
			data: { kind: "task", title: "Ship" },
		});
		documentStates.initialize(
			collection.name,
			{
				type: "object",
				properties: { items: { type: "array" } },
				required: ["items"],
			},
			{ items: [] },
		);
		documentStates.initialize(
			item.name,
			{
				type: "object",
				properties: {
					kind: { type: "string" },
					title: { type: "string" },
				},
				required: ["kind", "title"],
			},
			{ kind: "task", title: "Ship" },
		);
		const collectionRevision = documentStates.get(collection.name)?.current
			.revision;
		const itemRevision = documentStates.get(item.name)?.current.revision;
		const ws = { readyState: 1, send: vi.fn() } as any;

		handler(
			{
				type: "state_patch",
				requestId: "collection-write",
				docName: collection.name,
				expectedRevision: 1,
				operation: { op: "replace", path: "/items", value: "blocked" },
			},
			ws,
		);
		handler(
			{
				type: "state_patch",
				requestId: "item-write",
				docName: item.name,
				expectedRevision: 1,
				operation: { op: "replace", path: "/kind", value: "decision" },
			},
			ws,
		);
		await settled();

		expect(documentStates.get(collection.name)?.current.revision).toBe(
			collectionRevision,
		);
		expect(documentStates.get(item.name)?.current).toMatchObject({
			revision: itemRevision,
			data: { kind: "task", title: "Ship" },
		});
		expect(
			ws.send.mock.calls.map(([payload]: [string]) => JSON.parse(payload)),
		).toEqual([
			expect.objectContaining({
				requestId: "collection-write",
				ok: false,
				message: {
					key: "msg_structured_workspace_collection_state_read_only",
					params: { name: collection.name },
				},
			}),
			expect.objectContaining({
				requestId: "item-write",
				ok: false,
				message: { key: "msg_state_invalid" },
			}),
		]);
		dispose();
	});

	it("replaces one terminal value and acknowledges the resulting revision", async () => {
		const { store, documents, documentStates, handler, dispose } = fixture();
		const doc = makeDoc("checklist");
		const page = doc.pages[0];
		if (!page) throw new Error("Fixture page missing.");
		page.html = '<input type="checkbox" data-maket-bind="state.done">';
		store.saveDoc(doc);
		documents.loadAll();
		documentStates.initialize(
			"checklist",
			{
				type: "object",
				properties: { done: { type: "boolean" } },
				required: ["done"],
			},
			{ done: false },
		);
		const ws = { readyState: 1, send: vi.fn() } as any;

		handler(
			{
				type: "state_patch",
				requestId: "request-1",
				docName: "checklist",
				expectedRevision: 1,
				operation: { op: "replace", path: "/done", value: true },
			},
			ws,
		);
		await settled();

		expect(documentStates.get("checklist")?.current).toMatchObject({
			revision: 2,
			data: { done: true },
		});
		expect(JSON.parse(ws.send.mock.calls[0][0])).toEqual({
			type: "state_patch_result",
			requestId: "request-1",
			ok: true,
			revision: 2,
		});
		dispose();
	});

	it("replaces text and select string values through the same terminal endpoint", async () => {
		const { store, documents, documentStates, handler, dispose } = fixture();
		const doc = makeDoc("form-controls");
		const page = doc.pages[0];
		if (!page) throw new Error("Fixture page missing.");
		page.html =
			'<input type="text" data-maket-bind="state.title"><select data-maket-bind="state.status"><option value="todo">À faire</option><option value="done">Fait</option></select>';
		store.saveDoc(doc);
		documents.loadAll();
		documentStates.initialize(
			"form-controls",
			{
				type: "object",
				properties: {
					title: { type: "string" },
					status: { type: "string", enum: ["todo", "done"] },
				},
				required: ["title", "status"],
			},
			{ title: "Opening", status: "todo" },
		);
		const ws = { readyState: 1, send: vi.fn() } as any;

		handler(
			{
				type: "state_patch",
				requestId: "request-title",
				docName: "form-controls",
				expectedRevision: 1,
				operation: { op: "replace", path: "/title", value: "Closing" },
			},
			ws,
		);
		await settled();
		handler(
			{
				type: "state_patch",
				requestId: "request-status",
				docName: "form-controls",
				expectedRevision: 2,
				operation: { op: "replace", path: "/status", value: "done" },
			},
			ws,
		);
		await settled();

		expect(documentStates.get("form-controls")?.current).toMatchObject({
			revision: 3,
			data: { title: "Closing", status: "done" },
		});
		expect(JSON.parse(ws.send.mock.calls[0][0])).toMatchObject({
			requestId: "request-title",
			ok: true,
			revision: 2,
		});
		expect(JSON.parse(ws.send.mock.calls[1][0])).toMatchObject({
			requestId: "request-status",
			ok: true,
			revision: 3,
		});
		dispose();
	});

	it("rejects terminal paths that are not exposed by an active binding", async () => {
		const { store, documents, documentStates, handler, dispose } = fixture();
		const doc = makeDoc("conditional-form");
		const page = doc.pages[0];
		if (!page) throw new Error("Fixture page missing.");
		page.html =
			'{{#state.visible}}<input type="text" data-maket-bind="state.secret">{{/state.visible}}';
		store.saveDoc(doc);
		documents.loadAll();
		documentStates.initialize(
			"conditional-form",
			{
				type: "object",
				properties: {
					visible: { type: "boolean" },
					secret: { type: "string" },
				},
				required: ["visible", "secret"],
			},
			{ visible: false, secret: "private" },
		);
		const ws = { readyState: 1, send: vi.fn() } as any;

		handler(
			{
				type: "state_patch",
				requestId: "request-hidden",
				docName: "conditional-form",
				expectedRevision: 1,
				operation: {
					op: "replace",
					path: "/secret",
					value: "exposed",
				},
			},
			ws,
		);
		await settled();

		expect(documentStates.get("conditional-form")?.current).toMatchObject({
			revision: 1,
			data: { visible: false, secret: "private" },
		});
		expect(JSON.parse(ws.send.mock.calls[0][0])).toMatchObject({
			type: "state_patch_result",
			requestId: "request-hidden",
			ok: false,
			message: {
				key: "msg_state_path_not_bound",
				params: { path: "/secret" },
			},
		});
		dispose();
	});

	it("rejects a stale terminal patch without changing authoritative state", async () => {
		const { store, bus, documents, documentStates, handler, dispose } =
			fixture();
		const doc = makeDoc("checklist");
		const page = doc.pages[0];
		if (!page) throw new Error("Fixture page missing.");
		page.html = '<input type="checkbox" data-maket-bind="state.done">';
		store.saveDoc(doc);
		documents.loadAll();
		documentStates.initialize(
			"checklist",
			{
				type: "object",
				properties: { done: { type: "boolean" } },
				required: ["done"],
			},
			{ done: false },
		);
		const ws = { readyState: 1, send: vi.fn() } as any;
		const rebroadcast = vi.fn();
		bus.on("document:saved", rebroadcast);

		handler(
			{
				type: "state_patch",
				requestId: "request-stale",
				docName: "checklist",
				expectedRevision: 2,
				operation: { op: "replace", path: "/done", value: true },
			},
			ws,
		);
		await settled();

		expect(documentStates.get("checklist")?.current).toMatchObject({
			revision: 1,
			data: { done: false },
		});
		expect(JSON.parse(ws.send.mock.calls[0][0])).toMatchObject({
			type: "state_patch_result",
			requestId: "request-stale",
			ok: false,
			message: {
				key: "msg_state_revision_conflict",
				params: { expected: 2, current: 1 },
			},
		});
		expect(rebroadcast).toHaveBeenCalledWith({ docName: "checklist" });
		dispose();
	});

	it("keeps state validation details out of the localized browser signal", async () => {
		const { store, documents, documentStates, handler, dispose } = fixture();
		const doc = makeDoc("typed-form");
		const page = doc.pages[0];
		if (!page) throw new Error("Fixture page missing.");
		page.html = '<input type="checkbox" data-maket-bind="state.done">';
		store.saveDoc(doc);
		documents.loadAll();
		documentStates.initialize(
			"typed-form",
			{
				type: "object",
				properties: { done: { type: "boolean" } },
				required: ["done"],
			},
			{ done: false },
		);
		const ws = { readyState: 1, send: vi.fn() } as any;

		handler(
			{
				type: "state_patch",
				requestId: "request-invalid-type",
				docName: "typed-form",
				expectedRevision: 1,
				operation: { op: "replace", path: "/done", value: "yes" },
			},
			ws,
		);
		await settled();

		expect(JSON.parse(ws.send.mock.calls[0][0])).toEqual({
			type: "state_patch_result",
			requestId: "request-invalid-type",
			ok: false,
			message: { key: "msg_state_invalid" },
		});
		dispose();
	});
});

describe("ws-handler — lock guards", () => {
	it("refuses generic deletion of a Structured Workspace document", () => {
		const { store, bus, documents, handler, dispose } = fixture();
		const instance = makeDoc("instance");
		instance.meta.structuredWorkspace = {
			role: "item",
			workspaceId: "workspace-1",
			collectionId: "backlog",
			itemId: "item-1",
			bindingId: "task",
		};
		store.saveDocs([instance, makeDoc("other")]);
		documents.loadAll();
		expect(documents.resolve("instance")).toBeNull();
		documents.resolveOrLoad("instance");
		const toast = vi.fn();
		bus.on("toast", toast);

		handler({ type: "delete_document", name: "instance" }, STUB_WS);

		expect(documents.resolve("instance")).not.toBeNull();
		expect(toast).toHaveBeenCalledWith(
			expect.objectContaining({
				key: "toast_structured_workspace_document_delete",
				params: { doc: "instance" },
			}),
		);
		dispose();
	});

	it("refuses delete_document when the doc is locked", () => {
		const { store, bus, documents, handler, dispose } = fixture();
		const locked = makeDoc("locked");
		locked.meta.locked = true;
		store.saveDoc(locked);
		store.saveDoc(makeDoc("other"));
		documents.loadAll();
		const toast = vi.fn();
		bus.on("toast", toast);

		handler({ type: "delete_document", name: "locked" }, STUB_WS);

		expect(documents.resolve("locked")).not.toBeNull();
		expect(store.loadOne("locked")).not.toBeNull();
		expect(toast).toHaveBeenCalledWith(
			expect.objectContaining({
				key: "toast_document_locked_delete",
				params: { doc: "locked" },
			}),
		);
		dispose();
	});

	it("refuses rename_document when the doc is locked", () => {
		const { store, bus, documents, handler, dispose } = fixture();
		const locked = makeDoc("locked");
		locked.meta.locked = true;
		store.saveDoc(locked);
		documents.loadAll();
		const toast = vi.fn();
		bus.on("toast", toast);

		handler(
			{ type: "rename_document", name: "locked", newName: "renamed" },
			STUB_WS,
		);

		expect(documents.resolve("locked")).not.toBeNull();
		expect(documents.resolve("renamed")).toBeNull();
		expect(toast).toHaveBeenCalled();
		dispose();
	});

	it("refuses update_meta when the doc is locked", () => {
		const { store, bus, documents, handler, dispose } = fixture();
		const locked = makeDoc("locked");
		locked.meta.locked = true;
		store.saveDoc(locked);
		documents.loadAll();
		const toast = vi.fn();
		bus.on("toast", toast);

		handler(
			{
				type: "update_meta",
				docName: "locked",
				designNotes: "should be ignored",
			},
			STUB_WS,
		);

		expect(documents.resolve("locked")?.meta.designNotes).toBeUndefined();
		expect(toast).toHaveBeenCalled();
		dispose();
	});

	it("still allows lock_document to toggle a locked doc back to unlocked", () => {
		const { store, documents, handler, dispose } = fixture();
		const locked = makeDoc("locked");
		locked.meta.locked = true;
		store.saveDoc(locked);
		documents.loadAll();

		handler({ type: "lock_document", name: "locked", locked: false }, STUB_WS);

		expect(documents.resolve("locked")?.meta.locked).toBe(false);
		dispose();
	});
});

describe("ws-handler — document and canvas flows", () => {
	it("routes Workspace rename and delete commands through the aggregate", () => {
		const { store, structuredWorkspaces, handler, dispose } = fixture();
		const workspace = structuredWorkspaces.create({
			name: "Draft",
			allowIncomplete: true,
			dataSchema: { properties: { id: { type: "string" } }, required: ["id"] },
			representationSchema: { version: 1, collections: {} },
		});

		handler(
			{
				type: "rename_structured_workspace",
				workspaceId: workspace.id,
				newName: "Planning",
				expectedRevision: 1,
			},
			STUB_WS,
		);
		expect(store.loadStructuredWorkspace(workspace.id)).toMatchObject({
			name: "Planning",
			revision: 2,
		});

		handler(
			{ type: "delete_structured_workspace", workspaceId: workspace.id },
			STUB_WS,
		);
		expect(store.loadStructuredWorkspace(workspace.id)).toBeNull();
		dispose();
	});

	it("requires Workspace context to open an owned template", () => {
		const { documents, structuredWorkspaces, handler, dispose } = fixture();
		const template = makeDoc("Owned template");
		documents.all().set(template.name, template);
		documents.persist(template.name);
		const workspace = structuredWorkspaces.create({
			name: "Incomplete",
			allowIncomplete: true,
			dataSchema: { properties: { id: { type: "string" } }, required: ["id"] },
			representationSchema: {
				version: 1,
				collections: {
					backlog: {
						identity: "/id",
						name: "Backlog",
						collectionTemplateDocumentId: "missing",
						bindings: {
							item: {
								schemaPath: "",
								detailTemplateDocumentId: template.name,
							},
						},
					},
				},
			},
		});
		const blocked = { readyState: 1, send: vi.fn() } as any;
		handler({ type: "load_document", name: template.name }, blocked);
		expect(blocked.send).not.toHaveBeenCalled();

		const allowed = { readyState: 1, send: vi.fn() } as any;
		handler(
			{
				type: "load_document",
				name: template.name,
				structuredWorkspace: { workspaceId: workspace.id },
			},
			allowed,
		);
		expect(allowed.send).toHaveBeenCalledOnce();
		dispose();
	});

	it("load_document sends a focused state and lazy-loads from the store", () => {
		const { store, handler, dispose } = fixture();
		store.saveDoc(makeDoc("lazy"));
		const ws = { readyState: 1, send: vi.fn() } as any;

		handler({ type: "load_document", name: "lazy" }, ws);

		expect(ws.send).toHaveBeenCalledOnce();
		const payload = JSON.parse(String(ws.send.mock.calls[0]?.[0])) as {
			type: string;
			doc: { name: string };
			addToWorkspace: boolean;
			focus: boolean;
		};
		expect(payload.type).toBe("state");
		expect(payload.doc.name).toBe("lazy");
		expect(payload.addToWorkspace).toBe(true);
		expect(payload.focus).toBe(true);
		dispose();
	});

	it.each(["render", "stateView", "send"] as const)(
		"contains load_document %s failures and keeps serving subsequent loads",
		async (failure) => {
			const documentRenderer = rendererStub();
			const { store, bus, handler, dispose } = fixture({ documentRenderer });
			const ws = { readyState: 1, send: vi.fn() } as any;
			const toast = vi.fn();
			bus.on("toast", toast);
			const rejectOnce = () => {
				throw new Error("Load failed");
			};
			if (failure === "send") ws.send.mockImplementationOnce(rejectOnce);
			else
				vi.spyOn(documentRenderer, failure).mockImplementationOnce(rejectOnce);
			try {
				store.saveDoc(makeDoc("recoverable"));
				handler({ type: "load_document", name: "recoverable" }, ws);
				await settled();
				expect(toast).toHaveBeenCalledWith(
					expect.objectContaining({
						level: "error",
						params: { detail: "Load failed" },
					}),
				);
				handler({ type: "load_document", name: "recoverable" }, ws);
				await settled();
				expect(JSON.parse(ws.send.mock.lastCall[0])).toMatchObject({
					type: "state",
					doc: { name: "recoverable" },
				});
			} finally {
				dispose();
			}
		},
	);

	it("load_document sends the rendered projection without replacing the persisted template", () => {
		const render = vi.fn((doc: Document) => ({
			...doc,
			pages: doc.pages.map((page) => ({
				...page,
				html: page.html?.replace("{{ state.title }}", "Ready"),
			})),
		}));
		const { store, handler, dispose } = fixture({
			documentRenderer: rendererStub(render),
		});
		const doc = makeDoc("living");
		doc.dataModel = "state";
		const page = doc.pages[0];
		if (!page) throw new Error("living fixture requires one page");
		page.html = '<h1 data-id="title">{{ state.title }}</h1>';
		store.saveDoc(doc);
		const ws = { readyState: 1, send: vi.fn() } as any;

		handler({ type: "load_document", name: "living" }, ws);

		const payload = JSON.parse(String(ws.send.mock.calls[0]?.[0])) as {
			doc: Document;
		};
		expect(render).toHaveBeenCalledOnce();
		expect(payload.doc.pages[0]?.html).toContain("Ready");
		expect(store.loadOne("living")?.pages[0]?.html).toContain(
			"{{ state.title }}",
		);
		dispose();
	});

	it("load_document ignores a forged Workspace context for a free document", () => {
		const render = vi.fn((doc: Document) => doc);
		const { store, handler, dispose } = fixture({
			documentRenderer: rendererStub(render),
		});
		store.saveDoc(makeDoc("Delivery backlog"));
		const ws = { readyState: 1, send: vi.fn() } as any;

		handler(
			{
				type: "load_document",
				name: "Delivery backlog",
				structuredWorkspace: {
					workspaceId: "delivery",
					collectionId: "backlog",
				},
			},
			ws,
		);

		expect(render).toHaveBeenCalledWith(
			expect.objectContaining({ name: "Delivery backlog" }),
			{ structuredWorkspace: undefined },
		);
		dispose();
	});

	it("workspace_update tracks which docs are displayed", () => {
		const { store, documents, handler, dispose } = fixture();
		store.saveDoc(makeDoc("a"));
		store.saveDoc(makeDoc("b"));
		documents.loadAll();

		handler({ type: "workspace_update", displayed: ["b"] }, STUB_WS);

		expect(documents.resolve("a")?._displayed).toBe(false);
		expect(documents.resolve("b")?._displayed).toBe(true);
		dispose();
	});

	it("open_onboarding creates and focuses the built-in help document", () => {
		const { store, documents, handler, dispose } = fixture();
		const ws = { readyState: 1, send: vi.fn() } as any;

		handler({ type: "open_onboarding", lang: "fr" }, ws);

		const name = onboardingDocumentName();
		const stored = store.loadOne(name);
		expect(stored?.category).toBe("help");
		expect(documents.resolve(name)?.meta.locked).toBe(true);
		expect(ws.send).toHaveBeenCalledOnce();
		const payload = JSON.parse(String(ws.send.mock.calls[0]?.[0])) as {
			type: string;
			doc: { name: string };
			addToWorkspace: boolean;
			focus: boolean;
		};
		expect(payload.type).toBe("state");
		expect(payload.doc.name).toBe(name);
		expect(payload.addToWorkspace).toBe(true);
		expect(payload.focus).toBe(true);
		dispose();
	});

	it("open_onboarding keeps one stable help document across locales", () => {
		const { store, documents, handler, dispose } = fixture();
		const ws = { readyState: 1, send: vi.fn() } as any;

		handler({ type: "open_onboarding", lang: "fr" }, ws);
		handler({ type: "open_onboarding", lang: "en" }, ws);

		const name = onboardingDocumentName();
		expect(
			[...documents.all().keys()].filter((key) => key === name),
		).toHaveLength(1);
		expect(store.loadOne(name)?.pages[0]?.name).toBe("Help");
		expect(
			store.loadAll().filter((doc) => doc.category === "help"),
		).toHaveLength(1);
		dispose();
	});

	it("update_meta mutates fields, clamps rating, and persists", () => {
		const { store, documents, bus, handler, dispose } = fixture();
		store.saveDoc(makeDoc("meta"));
		documents.loadAll();
		const updated = vi.fn();
		bus.on("meta:updated", updated);
		handler(
			{
				type: "update_meta",
				docName: "meta",
				designNotes: "design",
				teamNotes: "team",
				rating: 9,
				charte: "brand",
				category: " clients / / social ",
			},
			STUB_WS,
		);

		expect(documents.resolve("meta")).toMatchObject({
			category: "clients/social",
			meta: {
				designNotes: "design",
				teamNotes: "team",
				rating: 5,
				charte: "brand",
			},
		});
		expect(store.loadOne("meta")?.meta.rating).toBe(5);
		expect(updated).toHaveBeenCalledWith({ docName: "meta" });

		handler({ type: "update_meta", docName: "meta", charte: "" }, STUB_WS);
		expect(documents.resolve("meta")?.meta.charte).toBeUndefined();
		expect(store.loadOne("meta")?.meta.charte).toBeUndefined();
		expect(updated).toHaveBeenCalledTimes(2);
		dispose();
	});

	it("update_meta clears prose fields when the caller sends ``", () => {
		const { store, documents, handler, dispose } = fixture();
		const doc = makeDoc("meta-clear");
		doc.meta = { designNotes: "kept", teamNotes: "kept" };
		store.saveDoc(doc);
		documents.loadAll();

		handler(
			{
				type: "update_meta",
				docName: "meta-clear",
				designNotes: "",
				teamNotes: "",
			},
			STUB_WS,
		);

		expect(documents.resolve("meta-clear")?.meta).toMatchObject({
			designNotes: "",
			teamNotes: "",
		});
		dispose();
	});
});

describe("ws-handler — file and document mutations", () => {
	it("delete_asset removes the file, its thumb, db row, and emits assets:changed", () => {
		const { store, bus, handler, assetsDir, dispose } = fixture();
		const thumbsDir = join(assetsDir, "thumbs");
		mkdirSync(thumbsDir, { recursive: true });
		writeFileSync(join(assetsDir, "hero.png"), "hero");
		writeFileSync(join(thumbsDir, "hero.png.thumb.jpg"), "thumb");
		store.saveAsset({ filename: "hero.png", title: "Hero" });
		const changed = vi.fn();
		bus.on("assets:changed", changed);

		handler({ type: "delete_asset", filename: "hero.png" }, STUB_WS);

		expect(existsSync(join(assetsDir, "hero.png"))).toBe(false);
		expect(existsSync(join(thumbsDir, "hero.png.thumb.jpg"))).toBe(false);
		expect(store.loadAsset("hero.png")).toBeNull();
		expect(changed).toHaveBeenCalledWith({});
		dispose();
	});

	it("moves one image to another category and emits assets:changed", () => {
		const { store, bus, handler, assetsDir, dispose } = fixture();
		writeFileSync(join(assetsDir, "hero.png"), "hero");
		store.saveAsset({
			filename: "hero.png",
			title: "Hero",
			category: "Products/Heroes",
		});
		const changed = vi.fn();
		bus.on("assets:changed", changed);

		handler(
			{
				type: "update_asset_category",
				filename: "hero.png",
				category: " Campaigns / Summer ",
			},
			STUB_WS,
		);

		expect(store.loadAsset("hero.png")).toMatchObject({
			title: "Hero",
			category: "Campaigns/Summer",
		});
		expect(changed).toHaveBeenCalledWith({
			categoryUpdates: [{ filename: "hero.png", category: "Campaigns/Summer" }],
		});
		dispose();
	});

	it("moves an image category subtree while preserving descendants", () => {
		const { store, bus, handler, dispose } = fixture();
		store.saveAsset({ filename: "root.png", category: "Products/Heroes" });
		store.saveAsset({
			filename: "child.png",
			category: "Products/Heroes/Portraits",
		});
		store.saveAsset({ filename: "other.png", category: "Products/Other" });
		const changed = vi.fn();
		const saveAssets = vi.spyOn(store, "saveAssets");
		bus.on("assets:changed", changed);

		handler(
			{
				type: "move_asset_category",
				source: "Products/Heroes",
				destination: "Campaigns/Heroes",
			},
			STUB_WS,
		);

		expect(store.loadAsset("root.png")?.category).toBe("Campaigns/Heroes");
		expect(store.loadAsset("child.png")?.category).toBe(
			"Campaigns/Heroes/Portraits",
		);
		expect(store.loadAsset("other.png")?.category).toBe("Products/Other");
		expect(changed).toHaveBeenCalledTimes(1);
		expect(saveAssets).toHaveBeenCalledOnce();
		expect(changed).toHaveBeenCalledWith({
			categoryUpdates: [
				{ filename: "root.png", category: "Campaigns/Heroes" },
				{
					filename: "child.png",
					category: "Campaigns/Heroes/Portraits",
				},
			],
		});
		dispose();
	});

	it("delete_document keeps the last remaining doc intact", () => {
		const { store, documents, handler, dispose } = fixture();
		store.saveDoc(makeDoc("solo"));
		documents.loadAll();

		handler({ type: "delete_document", name: "solo" }, STUB_WS);

		expect(documents.resolve("solo")).not.toBeNull();
		dispose();
	});

	it("rename_document succeeds and emits one atomic rename", () => {
		const { store, documents, pending, bus, handler, dispose } = fixture();
		store.saveDoc(makeDoc("old"));
		documents.loadAll();
		pending.create({
			id: "rename-note",
			docName: "old",
			pageIndex: 0,
			elementId: "e0",
			type: "note",
			text: "Keep me",
		});
		const renamed = vi.fn();
		const toast = vi.fn();
		bus.on("document:renamed", renamed);
		bus.on("toast", toast);

		handler({ type: "rename_document", name: "old", newName: "new" }, STUB_WS);

		expect(documents.resolve("old")).toBeNull();
		expect(documents.resolve("new")?.name).toBe("new");
		expect(pending.forDoc("new")).toEqual([
			expect.objectContaining({ id: "rename-note", docName: "new" }),
		]);
		expect(renamed).toHaveBeenCalledWith({
			oldName: "old",
			docName: "new",
		});
		expect(toast).toHaveBeenCalledWith(
			expect.objectContaining({
				key: "toast_document_renamed",
				params: { from: "old", to: "new" },
			}),
		);
		dispose();
	});

	it("duplicate_document clones pages and always unlocks the clone", () => {
		const { store, documents, bus, handler, dispose } = fixture();
		const src = makeDoc("source");
		src.meta.locked = true;
		src.pages = [
			{
				id: "page-source",
				name: "P1",
				elements: [{ id: "a" }],
				html: '<p data-id="a">A</p>',
			},
		];
		store.saveDoc(src);
		documents.loadAll();
		const created = vi.fn();
		bus.on("document:created", created);

		handler(
			{ type: "duplicate_document", name: "source", newName: "copy" },
			STUB_WS,
		);

		expect(documents.resolve("copy")).toMatchObject({
			name: "copy",
			meta: { locked: false },
			pages: [{ name: "P1", html: '<p data-id="a">A</p>' }],
		});
		expect(created).toHaveBeenCalledWith({ docName: "copy" });
		dispose();
	});

	it.each(["state-backed", "workspace-owned"])(
		"rejects duplicate_document for %s documents without creating an orphan",
		(kind) => {
			const { store, documents, bus, handler, dispose } = fixture();
			const src = makeDoc("source");
			if (kind === "state-backed") src.dataModel = "state";
			else {
				src.meta.structuredWorkspace = {
					role: "item",
					workspaceId: "workspace-1",
					collectionId: "backlog",
					itemId: "task-1",
					bindingId: "task",
				};
			}
			store.saveDoc(src);
			documents.loadAll();
			documents.resolveOrLoad("source");
			const toast = vi.fn();
			bus.on("toast", toast);

			handler(
				{ type: "duplicate_document", name: "source", newName: "copy" },
				STUB_WS,
			);

			expect(documents.resolve("copy")).toBeNull();
			expect(store.loadOne("copy")).toBeNull();
			expect(toast).toHaveBeenCalledWith({
				key: "toast_document_duplicate_blocked",
				params: { doc: "source" },
				level: "error",
			});
			dispose();
		},
	);

	it("moves a category subtree while preserving descendant paths", () => {
		const {
			store,
			documents,
			bus,
			handler,
			pending,
			documentRenderer,
			wsRegistry,
			dispose,
		} = fixture();
		store.saveDoc(makeDoc("root", "Products/Workbench"));
		store.saveDoc(makeDoc("child", "Products/Workbench/Prototypes"));
		store.saveDoc(makeDoc("other", "Products/Other"));
		documents.loadAll();
		const updated = vi.fn();
		const saveDocs = vi.spyOn(store, "saveDocs");
		bus.on("meta:updated", updated);
		const send = vi.fn();
		wsRegistry.add({ readyState: 1, send });
		const collections = createCollections({ bus, documents, store });
		registerServerEvents({
			bus,
			collections,
			collectionCursors: createCollectionCursors({ bus, documents, store }),
			documents,
			documentRenderer,
			itemWindows: {} as never,
			mermaidDiagrams: {
				refreshCharte: () => ({ docNames: [], errors: [] }),
				refreshDocument: () => ({ docNames: [], errors: [] }),
			},
			structuredWorkspaces: { listViews: () => [] } as never,
			wsRegistry,
			pending,
		});

		handler(
			{
				type: "move_category",
				source: "Products/Workbench",
				destination: "Lab/Workbench",
			},
			STUB_WS,
		);

		expect(documents.resolve("root")?.category).toBe("Lab/Workbench");
		expect(documents.resolve("child")?.category).toBe(
			"Lab/Workbench/Prototypes",
		);
		expect(documents.resolve("other")?.category).toBe("Products/Other");
		expect(store.loadOne("child")?.category).toBe("Lab/Workbench/Prototypes");
		expect(updated).toHaveBeenCalledOnce();
		expect(saveDocs).toHaveBeenCalledOnce();
		expect(updated).toHaveBeenCalledWith({ docName: "root" });
		const signals = send.mock.calls.map(([payload]) => JSON.parse(payload));
		expect(signals.filter((signal) => signal.type === "state")).toHaveLength(1);
		const snapshot = signals.find((signal) => signal.type === "state") ?? {};
		expect(snapshot.docList).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ name: "root", category: "Lab/Workbench" }),
				expect.objectContaining({
					name: "child",
					category: "Lab/Workbench/Prototypes",
				}),
			]),
		);
		dispose();
	});

	it("refuses self-descendant moves and moves containing locked documents", () => {
		const { store, documents, handler, dispose } = fixture();
		const child = makeDoc("locked", "Products/Workbench/Child");
		child.meta = { locked: true };
		store.saveDoc(makeDoc("root", "Products/Workbench"));
		store.saveDoc(child);
		documents.loadAll();

		handler(
			{
				type: "move_category",
				source: "Products/Workbench",
				destination: "Products/Workbench/Child/New",
			},
			STUB_WS,
		);
		handler(
			{
				type: "move_category",
				source: "Products/Workbench",
				destination: "Lab/Workbench",
			},
			STUB_WS,
		);

		expect(documents.resolve("root")?.category).toBe("Products/Workbench");
		expect(documents.resolve("locked")?.category).toBe(
			"Products/Workbench/Child",
		);
		dispose();
	});
});

describe("ws-handler — text editing", () => {
	it("updates the targeted page html, strips active content, and emits document:saved", () => {
		const { store, documents, bus, handler, dispose } = fixture();
		const doc = createDocument({
			name: "editor",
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
					html: '<div data-id="a"><span>old</span></div>',
				},
				{
					name: "P2",
					elements: [],
					html: '<div data-id="b"><span>untouched</span></div>',
				},
			],
			activePage: 1,
		});
		store.saveDoc(doc);
		documents.loadAll();
		const savedEvt = vi.fn();
		bus.on("document:saved", savedEvt);

		handler(
			{
				type: "text_edit",
				docName: "editor",
				pageIndex: 0,
				elementId: "a",
				html: '<style>.x{}</style><script>alert(1)</script><img src="javascript:alert(1)"><span>new</span>',
			},
			STUB_WS,
		);

		const saved = documents.resolve("editor")?.pages[0]?.html ?? "";
		expect(saved).toContain("<span>new</span>");
		expect(saved).not.toContain("<style");
		expect(saved).not.toContain("<script");
		expect(saved).not.toContain("javascript:");
		expect(documents.resolve("editor")?.pages[1]?.html).toContain("untouched");
		expect(savedEvt).toHaveBeenCalledWith({ docName: "editor" });
		for (const field of ["page.number", "page.total", "client_name"]) {
			handler(
				{
					type: "text_edit",
					docName: "editor",
					pageIndex: 0,
					elementId: "a",
					html: `{{ ${field} }}`,
				},
				STUB_WS,
			);
			expect(documents.resolve("editor")?.pages[0]?.html).toContain(
				`{{ ${field} }}`,
			);
		}
		dispose();
	});

	it("rejects invalid state-template edits without changing persisted html", () => {
		const { store, documents, documentStates, handler, dispose } = fixture();
		const doc = createDocument({
			name: "state-editor",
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
					html: '<div data-id="a">{{ state.title }}</div>',
				},
			],
		});
		store.saveDoc(doc);
		documents.loadAll();
		documentStates.initialize(
			"state-editor",
			{
				type: "object",
				properties: { title: { type: "string" } },
				required: ["title"],
			},
			{ title: "Original" },
		);

		handler(
			{
				type: "text_edit",
				docName: "state-editor",
				pageIndex: 0,
				elementId: "a",
				html: "{{ page.number }}",
			},
			STUB_WS,
		);

		expect(documents.resolve("state-editor")?.pages[0]?.html).toBe(
			'<div data-id="a">{{ state.title }}</div>',
		);
		expect(store.loadOne("state-editor")?.pages[0]?.html).toBe(
			'<div data-id="a">{{ state.title }}</div>',
		);
		dispose();
	});

	it("rejects text edits on Structured Workspace template-controlled pages", () => {
		const { store, documents, handler, dispose } = fixture();
		const doc = makeDoc("workspace-item");
		const page = doc.pages[0];
		if (!page) throw new Error("Fixture page missing.");
		page.html = '<div data-id="a">Template content</div>';
		page.provenance = {
			kind: "template",
			workspaceId: "workspace-1",
			templateDocumentId: "template-1",
			templatePageId: "template-page-1",
		};
		store.saveDoc(doc);
		documents.loadAll();

		handler(
			{
				type: "text_edit",
				docName: doc.name,
				pageIndex: 0,
				elementId: "a",
				html: "Changed",
			},
			STUB_WS,
		);

		expect(documents.resolve(doc.name)?.pages[0]?.html).toContain(
			"Template content",
		);
		expect(store.loadOne(doc.name)?.pages[0]?.html).toContain(
			"Template content",
		);
		dispose();
	});

	it("rejects text edits on locked documents", () => {
		const { store, documents, handler, dispose } = fixture();
		const doc = makeDoc("locked-editor");
		const page = doc.pages[0];
		if (!page) throw new Error("Fixture page missing.");
		page.html = '<div data-id="a">Original</div>';
		doc.meta.locked = true;
		store.saveDoc(doc);
		documents.loadAll();

		handler(
			{
				type: "text_edit",
				docName: "locked-editor",
				pageIndex: 0,
				elementId: "a",
				html: "Changed",
			},
			STUB_WS,
		);

		expect(store.loadOne("locked-editor")?.pages[0]?.html).toContain(
			"Original",
		);
		dispose();
	});

	it("charte_save persists and emits charte:updated with CSS", () => {
		const { store, bus, handler, dispose } = fixture();
		const updates = vi.fn();
		bus.on("charte:updated", updates);

		handler(
			{
				type: "charte_save",
				name: "brand",
				description: "primary brand",
				tokens: { color: { primary: "#2563EB" } },
				voice: { personality: ["bold"] },
				rules: { titles: "sentence case" },
			},
			STUB_WS,
		);

		const stored = store.loadCharte("brand");
		expect(stored?.description).toBe("primary brand");
		expect(stored?.tokens.color?.primary).toBe("#2563EB");
		expect(stored?.voice?.personality).toEqual(["bold"]);
		expect(stored?.rules?.titles).toBe("sentence case");

		expect(updates).toHaveBeenCalledWith(
			expect.objectContaining({
				name: "brand",
				css: expect.stringContaining("--charte-color-primary: #2563EB"),
			}),
		);
		dispose();
	});

	it("charte_save rejects empty name with an error toast", () => {
		const { store, bus, handler, dispose } = fixture();
		const toast = vi.fn();
		bus.on("toast", toast);

		handler({ type: "charte_save", name: "  " } as any, STUB_WS);

		expect(store.loadAllChartes()).toHaveLength(0);
		expect(toast).toHaveBeenCalledWith(
			expect.objectContaining({ level: "error" }),
		);
		dispose();
	});

	it("charte_save emits charte:updated with the font @import so clients live-reload Google Fonts", () => {
		const { bus, handler, dispose } = fixture();
		const updates = vi.fn();
		bus.on("charte:updated", updates);

		handler(
			{
				type: "charte_save",
				name: "brand",
				tokens: { font: { heading: "Fraunces", body: "Inter" } },
			},
			STUB_WS,
		);

		expect(updates).toHaveBeenCalledTimes(1);
		const css = (updates.mock.calls[0]?.[0] as { css: string } | undefined)
			?.css;
		// Font import emitted so client's ensureCharteFonts() picks up new Google Fonts.
		expect(css).toMatch(/@import\s+url\(['"]https:\/\/fonts\.googleapis\.com/);
		expect(css).toContain("family=Fraunces");
		expect(css).toContain("family=Inter");
		// Vars still present.
		expect(css).toMatch(/--charte-font-heading:\s*Fraunces/);
		dispose();
	});

	it.each([
		["tokens as string", { tokens: "oops" as unknown }],
		["tokens group value as array", { tokens: { color: ["#fff"] as unknown } }],
		[
			"tokens non-string value",
			{ tokens: { color: { primary: 42 as unknown } } },
		],
		["voice as array", { voice: ["nope" as unknown] }],
		["rules as number", { rules: 7 as unknown }],
	])(
		"charte_save rejects malformed payload (%s) without persisting",
		(_, extra) => {
			const { store, bus, handler, dispose } = fixture();
			const toast = vi.fn();
			const updates = vi.fn();
			bus.on("toast", toast);
			bus.on("charte:updated", updates);

			handler({ type: "charte_save", name: "brand", ...extra } as any, STUB_WS);

			expect(store.loadAllChartes()).toHaveLength(0);
			expect(updates).not.toHaveBeenCalled();
			expect(toast).toHaveBeenCalledWith(
				expect.objectContaining({ level: "error" }),
			);
			dispose();
		},
	);
});

describe("ws-handler — item document form", () => {
	async function openedItem() {
		const current = fixture();
		const workspace = current.structuredWorkspaces.create({
			name: "Form",
			dataSchema: {
				type: "object",
				properties: { id: { type: "string" }, title: { type: "string" } },
				required: ["id", "title"],
			},
			representationSchema: {
				version: 1,
				collections: {
					items: {
						identity: "/id",
						name: "Items",
						detailTemplateHtml:
							'<input data-id="title" type="text" data-maket-bind="state.title"><input data-id="id" type="text" data-maket-bind="state.id">',
					},
				},
			},
		});
		await current.structuredWorkspaces.addItem({
			workspace: workspace.id,
			itemId: "one",
			collectionId: "items",
			bindingId: "item",
			documentName: "Form one",
			data: { id: "one", title: "First" },
		});
		expect(current.documents.resolve("Form one")).toBeNull();
		const events: string[] = [];
		for (const event of [
			"document:created",
			"document:saved",
			"document-state:changed",
			"structured-workspace:source-changed",
		] as const)
			current.bus.on(event, () => events.push(event));
		const ws = { readyState: 1, send: vi.fn() } as any;
		current.handler(
			{
				type: "load_document",
				name: "Form one",
				structuredWorkspace: { workspaceId: workspace.id },
			} as never,
			ws,
		);
		const document = current.documents.resolve("Form one");
		if (!document)
			throw new Error("The open path did not create the item document.");
		const row = () =>
			current.store.loadStructuredWorkspaceItem(workspace.id, "one");
		const patch = (
			expectedRevision: number,
			title: string,
			path = "/title",
		) => {
			ws.send.mockClear();
			current.handler(
				{
					type: "state_patch",
					requestId: `request-${expectedRevision}-${title}`,
					docName: "Form one",
					expectedRevision,
					operation: { op: "replace", path, value: title },
				},
				ws,
			);
		};
		const answer = () =>
			ws.send.mock.calls
				.map(([message]: [string]) => JSON.parse(message))
				.find(
					(message: { type: string }) => message.type === "state_patch_result",
				);
		return { ...current, workspace, document, events, row, patch, answer };
	}

	it("creates the item document on first open with its deterministic id and the row as its state", async () => {
		const { document, documentStates, events, row, dispose } =
			await openedItem();
		expect(document.id).toBe(row()?.documentId);
		expect(document.meta.structuredWorkspace).toMatchObject({
			role: "item",
			itemId: "one",
		});
		expect(documentStates.get("Form one")?.current).toMatchObject({
			revision: 1,
			data: { title: "First" },
		});
		expect(events).toContain("document:created");
		dispose();
	});

	it("writes a form patch through the item source and refreshes the mirror from the row", async () => {
		const { documentStates, events, row, patch, answer, dispose } =
			await openedItem();
		events.length = 0;
		patch(1, "Second");
		await settled();
		expect(answer()).toMatchObject({ ok: true, revision: 2 });
		expect(row()).toMatchObject({ revision: 2, data: { title: "Second" } });
		expect(documentStates.get("Form one")?.current).toMatchObject({
			revision: 2,
			data: { title: "Second" },
		});
		expect(documentStates.history("Form one").map((r) => r.revision)).toEqual([
			2,
		]);
		expect(events).toContain("structured-workspace:source-changed");
		expect(events).toContain("document-state:changed");
		dispose();
	});

	it("refuses a stale patch with the revision conflict and the current data for the form to reload", async () => {
		const { documentStates, events, row, patch, answer, dispose } =
			await openedItem();
		patch(1, "Second");
		await settled();
		events.length = 0;
		patch(1, "Late");
		await settled();
		expect(answer()).toMatchObject({
			ok: false,
			message: {
				key: "msg_state_revision_conflict",
				params: { expected: 1, current: 2 },
			},
		});
		expect(events).toContain("document:saved");
		expect(row()).toMatchObject({ revision: 2, data: { title: "Second" } });
		expect(documentStates.get("Form one")?.current.data).toEqual({
			id: "one",
			title: "Second",
		});
		dispose();
	});

	it("refuses a patch of the identity with the localized message naming the identity field", async () => {
		const { patch, answer, row, documentStates, dispose } = await openedItem();
		patch(1, "two", "/id");
		await settled();
		expect(answer()).toMatchObject({
			ok: false,
			message: {
				key: "msg_item_identity_kept",
				params: { item: "one", field: "/id" },
			},
		});
		expect(row()).toMatchObject({
			revision: 1,
			data: { id: "one", title: "First" },
		});
		expect(documentStates.get("Form one")?.current.data).toEqual({
			id: "one",
			title: "First",
		});
		patch(1, "Second");
		await settled();
		expect(answer()).toMatchObject({ ok: true, revision: 2 });
		dispose();
	});

	it("refuses a WS rename or duplicate to the name of an item never opened", async () => {
		const current = await openedItem();
		await current.structuredWorkspaces.addItem({
			workspace: current.workspace.id,
			itemId: "two",
			collectionId: "items",
			bindingId: "item",
			documentName: "Form two",
			data: { id: "two", title: "Second" },
		});
		current.store.saveDoc(makeDoc("Scratch"));
		current.documents.loadAll();
		const toasts: Array<{ key: string; params?: unknown }> = [];
		current.bus.on("toast", (toast) => toasts.push(toast));
		current.handler(
			{ type: "rename_document", name: "Scratch", newName: "Form two" },
			STUB_WS,
		);
		current.handler(
			{ type: "duplicate_document", name: "Scratch", newName: "Form two" },
			STUB_WS,
		);
		expect(toasts).toEqual([
			expect.objectContaining({
				key: "toast_document_name_taken",
				params: { name: "Form two" },
			}),
			expect.objectContaining({
				key: "toast_document_name_taken",
				params: { name: "Form two" },
			}),
		]);
		expect(current.documents.resolve("Form two")).toBeNull();
		expect(current.documents.resolve("Scratch")).not.toBeNull();
		current.dispose();
	});

	it("answers the lock refusal first on a locked item document", async () => {
		const { document, row, patch, answer, dispose } = await openedItem();
		document.meta.locked = true;
		patch(1, "Forbidden");
		await settled();
		expect(answer()).toMatchObject({
			ok: false,
			message: { key: "msg_document_locked", params: { name: "Form one" } },
		});
		expect(row()).toMatchObject({ revision: 1, data: { title: "First" } });
		dispose();
	});
});

describe("ws-handler — collection cursor", () => {
	function cursorFixture() {
		const base = fixture();
		const collections = createCollections({
			bus: base.bus,
			documents: base.documents,
			store: base.store,
		});
		const collectionCursors = createCollectionCursors({
			bus: base.bus,
			documents: base.documents,
			store: base.store,
		});
		const handler = createWsHandler({
			assets: createAssetsService({ assetsDir: base.assetsDir }),
			bus: base.bus,
			collections,
			collectionCursors,
			documentRenderer: rendererStub(),
			documentStateMutations: base.documentStateMutations,
			documentStates: base.documentStates,
			documents: base.documents,
			itemWindows: windowsOf(base.structuredWorkspaces),
			pending: base.pending,
			settings: settingsStub(),
			store: base.store,
			structuredWorkspaces: base.structuredWorkspaces,
			wsRegistry: base.wsRegistry,
		});
		collections.save({
			name: "clients",
			schema: {
				type: "object",
				properties: { client_name: { type: "string" } },
				required: ["client_name"],
				additionalProperties: false,
			},
			members: [
				{ id: "member_1", position: 0, data: { client_name: "Acme" } },
				{ id: "member_2", position: 1, data: { client_name: "Globex" } },
			],
		});
		const doc = makeDoc("poster");
		const page = doc.pages[0];
		if (page) page.collection = { name: "clients" };
		base.store.saveDoc(doc);
		base.documents.loadAll();
		return { ...base, handler, collectionCursors };
	}

	it("moves the cursor and defaults are page-scoped", () => {
		const { handler, collectionCursors, dispose } = cursorFixture();
		handler(
			{
				type: "collection_cursor_set",
				docName: "poster",
				pageIndex: 0,
				mode: "rendered",
				memberId: "member_2",
			},
			STUB_WS,
		);
		expect(collectionCursors.resolve("poster", 0)).toEqual(
			expect.objectContaining({ mode: "rendered", memberId: "member_2" }),
		);
		dispose();
	});

	it("rejects invalid modes and toasts on unknown rows", () => {
		const { bus, handler, collectionCursors, dispose } = cursorFixture();
		const toasts: string[] = [];
		bus.on("toast", ({ key, params }) =>
			toasts.push(key === "toast_detail" ? String(params?.detail ?? "") : key),
		);

		handler(
			{
				type: "collection_cursor_set",
				docName: "poster",
				pageIndex: 0,
				mode: "sideways",
			} as never,
			STUB_WS,
		);
		expect(collectionCursors.resolve("poster", 0)?.mode).toBe("rendered");

		handler(
			{
				type: "collection_cursor_set",
				docName: "poster",
				pageIndex: 0,
				memberId: "ghost",
			},
			STUB_WS,
		);
		expect(toasts).toContain("msg_row_not_found");
		dispose();
	});
});

const itemWindowsOf = new WeakMap<StructuredWorkspaces, ItemWindows>();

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
	itemWindowsOf.set(workspaces, itemWindows);
	return workspaces;
}

/** The collection windows of an engine built by structuredWorkspacesWithSources. */
function windowsOf(workspaces: StructuredWorkspaces): ItemWindows {
	const windows = itemWindowsOf.get(workspaces);
	if (!windows) throw new Error("engine built without item windows");
	return windows;
}

describe("ws-handler — hand composition", () => {
	it("confirms the exact created element only to the requesting socket and returns a correlated refusal", () => {
		const { documents, handler, dispose } = fixture();
		const doc = createDocument({
			name: "placement-ack",
			canvas: {
				format: "A4",
				orientation: "portrait",
				w: 210,
				h: 297,
				bg: "#fff",
			},
			pages: [{ name: "Page 1", html: BLANK_PAGE_HTML, elements: [] }],
		});
		documents.all().set(doc.name, doc);
		const socket = { ...STUB_WS, send: vi.fn() };
		handler(
			{
				type: "element_add",
				requestId: "place-1",
				docName: doc.name,
				pageIndex: 0,
				kind: "text",
				box: { left: 25, top: 35, width: 80, height: 15 },
				text: "Confirmed text",
			},
			socket,
		);
		const answers = () =>
			socket.send.mock.calls
				.map(([raw]: [unknown]) => JSON.parse(String(raw)))
				.filter(
					(message: { type: string }) => message.type === "element_add_result",
				);
		const answer = answers()[0];
		expect(answer).toMatchObject({
			type: "element_add_result",
			requestId: "place-1",
			ok: true,
			elementId: expect.any(String),
		});
		expect(doc.pages[0]?.html).toContain(`data-id="${answer.elementId}"`);
		expect(doc.pages[0]?.html).toContain("Confirmed text");
		doc.meta.locked = true;
		handler(
			{
				type: "element_add",
				requestId: "place-2",
				docName: doc.name,
				pageIndex: 0,
				kind: "frame",
				box: { left: 10, top: 10, width: 20, height: 20 },
			},
			socket,
		);
		expect(answers()[1]).toMatchObject({
			requestId: "place-2",
			ok: false,
			error: expect.stringContaining("locked"),
		});
		expect(doc.pages[0]?.html).not.toContain("frame-");
		dispose();
	});

	const box = { left: 20, top: 30, width: 80, height: 40 };

	function pageHtml(
		documents: ReturnType<typeof fixture>["documents"],
		name: string,
		index = 0,
	): string {
		return documents.resolve(name)?.pages[index]?.html ?? "";
	}

	function placedIds(html: string): string[] {
		return [...html.matchAll(/data-id="([^"]+)"/g)].map((match) => match[1]!);
	}

	it("creates a blank A4 portrait document in the given category and refuses a taken name", () => {
		const { documents, bus, handler, dispose } = fixture();
		const created = vi.fn();
		const toast = vi.fn();
		bus.on("document:created", created);
		bus.on("toast", toast);

		handler(
			{ type: "document_create", name: "Affiche", category: "essais" },
			STUB_WS,
		);

		const doc = documents.resolve("Affiche");
		expect(doc?.category).toBe("essais");
		expect(doc?.canvas).toMatchObject({
			format: "A4",
			orientation: "portrait",
			w: 210,
			h: 297,
		});
		expect(doc?.pages).toHaveLength(1);
		expect(doc?.pages[0]?.html).toBe(BLANK_PAGE_HTML);
		expect(created).toHaveBeenCalledWith({ docName: "Affiche" });

		handler(
			{ type: "document_create", name: "Affiche", category: "general" },
			STUB_WS,
		);
		expect(toast).toHaveBeenCalledWith(
			expect.objectContaining({
				key: "toast_document_name_taken",
				params: { name: "Affiche" },
			}),
		);
		expect(documents.resolve("Affiche")?.category).toBe("essais");
		dispose();
	});

	it("appends a blank page and sets a fixed format, refusing AUTO as a target", () => {
		const { store, documents, bus, handler, dispose } = fixture();
		store.saveDoc(makeDoc("hand"));
		documents.loadAll();
		const loaded = vi.fn();
		const canvas = vi.fn();
		bus.on("document:loaded", loaded);
		bus.on("canvas:changed", canvas);

		handler({ type: "page_add", docName: "hand" }, STUB_WS);
		expect(documents.resolve("hand")?.pages.map((page) => page.name)).toEqual([
			"Page 1",
			"Page 2",
		]);
		expect(pageHtml(documents, "hand", 1)).toBe(BLANK_PAGE_HTML);
		expect(loaded).toHaveBeenCalledWith({ docName: "hand" });

		handler(
			{
				type: "canvas_format_set",
				docName: "hand",
				format: "A5",
				orientation: "landscape",
			},
			STUB_WS,
		);
		expect(store.loadOne("hand")?.canvas).toMatchObject({
			format: "A5",
			orientation: "landscape",
			w: 210,
			h: 148,
		});
		expect(canvas).toHaveBeenCalledWith({ docName: "hand" });

		for (const format of ["AUTO", "B9"]) {
			handler(
				{
					type: "canvas_format_set",
					docName: "hand",
					format,
					orientation: "portrait",
				},
				STUB_WS,
			);
		}
		expect(store.loadOne("hand")?.canvas.format).toBe("A5");
		dispose();
	});

	it("confirms the exact added page, removes it by identity, and protects the last or locked page", () => {
		const { store, documents, handler, dispose } = fixture();
		store.saveDoc(makeDoc("pages"));
		documents.loadAll();
		const send = vi.fn();
		const client = { send } as unknown as typeof STUB_WS;
		handler({ type: "page_add", docName: "pages", requestId: "add" }, client);
		const doc = documents.resolve("pages");
		if (!doc?.pages[0] || !doc.pages[1]) throw new Error("Pages missing");
		const firstId = doc.pages[0].id;
		const added = doc.pages[1];
		expect(JSON.parse(send.mock.calls.at(-1)?.[0] ?? "{}")).toEqual({
			type: "page_change_result",
			requestId: "add",
			ok: true,
			pageId: added.id,
		});
		handler(
			{
				type: "page_remove",
				docName: "pages",
				pageId: added.id,
				requestId: "remove",
			},
			client,
		);
		expect(store.loadOne("pages")?.pages).toHaveLength(1);
		expect(JSON.parse(send.mock.calls.at(-1)?.[0] ?? "{}")).toMatchObject({
			requestId: "remove",
			ok: true,
			pageId: firstId,
		});
		handler(
			{
				type: "page_remove",
				docName: "pages",
				pageId: firstId,
				requestId: "last",
			},
			client,
		);
		expect(JSON.parse(send.mock.calls.at(-1)?.[0] ?? "{}")).toMatchObject({
			requestId: "last",
			ok: false,
		});
		handler(
			{ type: "page_add", docName: "pages", requestId: "another" },
			client,
		);
		doc.meta.locked = true;
		handler(
			{
				type: "page_remove",
				docName: "pages",
				pageId: doc.pages[1]?.id ?? "missing",
				requestId: "locked",
			},
			client,
		);
		expect(JSON.parse(send.mock.calls.at(-1)?.[0] ?? "{}")).toMatchObject({
			requestId: "locked",
			ok: false,
		});
		expect(doc.pages).toHaveLength(2);
		dispose();
	});

	it("moves an AUTO document to a fixed format, after which elements can be placed", () => {
		const { store, documents, handler, dispose } = fixture();
		const auto = makeDoc("auto");
		auto.canvas = {
			format: "AUTO",
			orientation: "portrait",
			w: 180,
			h: 1,
			bg: "#fff",
		};
		store.saveDoc(auto);
		documents.loadAll();

		handler(
			{
				type: "element_add",
				docName: "auto",
				pageIndex: 0,
				kind: "frame",
				box,
			},
			STUB_WS,
		);
		expect(pageHtml(documents, "auto")).toBe("");

		handler(
			{
				type: "canvas_format_set",
				docName: "auto",
				format: "A4",
				orientation: "portrait",
			},
			STUB_WS,
		);
		expect(documents.resolve("auto")?.canvas).toMatchObject({
			format: "A4",
			w: 210,
			h: 297,
		});
		handler(
			{
				type: "element_add",
				docName: "auto",
				pageIndex: 0,
				kind: "frame",
				box,
			},
			STUB_WS,
		);
		expect(placedIds(pageHtml(documents, "auto"))).toEqual([
			"page",
			expect.stringMatching(/^frame-/),
		]);
		dispose();
	});

	it("places text, image and frame as absolute mm HTML, moves, resizes, removes and edits them", () => {
		const { store, documents, bus, handler, assetsDir, dispose } = fixture();
		writeFileSync(join(assetsDir, "photo.png"), Buffer.from([0x89, 0x50]));
		store.saveDoc(makeDoc("hand"));
		documents.loadAll();
		const saved = vi.fn();
		bus.on("document:saved", saved);

		handler(
			{
				type: "element_add",
				docName: "hand",
				pageIndex: 0,
				kind: "frame",
				box,
			},
			STUB_WS,
		);
		handler(
			{
				type: "element_add",
				docName: "hand",
				pageIndex: 0,
				kind: "image",
				asset: "photo.png",
				box: { left: 110, top: 30, width: 60, height: 40 },
			},
			STUB_WS,
		);
		handler(
			{
				type: "element_add",
				docName: "hand",
				pageIndex: 0,
				kind: "text",
				text: "Bonjour",
				box: { left: 25, top: 35, width: 70, height: 15 },
			},
			STUB_WS,
		);
		let html = store.loadOne("hand")?.pages[0]?.html ?? "";
		expect(
			html.startsWith('<div data-id="page" style="position:relative;'),
		).toBe(true);
		const [rootId, frameId, imageId, textId] = placedIds(html);
		expect(rootId).toBe("page");
		expect(frameId).toMatch(/^frame-[0-9a-f]{8}$/);
		expect(imageId).toMatch(/^image-[0-9a-f]{8}$/);
		expect(textId).toMatch(/^text-[0-9a-f]{8}$/);
		expect(html).toContain(
			"position:absolute;box-sizing:border-box;margin:0;padding:0;border:0.5mm solid #334155;left:20mm;top:30mm;width:80mm;height:40mm",
		);
		expect(html).toContain('src="/assets/photo.png"');
		expect(html.match(/data-maket-layout="ignore"/g)).toHaveLength(2);
		expect(html.match(/data-noedit=""/g)).toHaveLength(2);
		expect(html).toContain(">Bonjour</div>");
		expect(saved).toHaveBeenCalledTimes(3);

		handler(
			{
				type: "element_box_set",
				docName: "hand",
				pageIndex: 0,
				elementId: textId!,
				box: { left: 30.04, top: 40, width: 90, height: 20 },
			},
			STUB_WS,
		);
		html = pageHtml(documents, "hand");
		expect(html).toContain(
			`data-id="${textId}" style="position:absolute;box-sizing:border-box;margin:0;padding:1mm;font-size:12pt;line-height:1.3;color:var(--charte-color-text,var(--charte-color-ink,#1f2937));left:30mm;top:40mm;width:90mm;height:20mm"`,
		);

		handler(
			{
				type: "text_edit",
				docName: "hand",
				pageIndex: 0,
				elementId: textId!,
				html: "Salut",
			},
			STUB_WS,
		);
		expect(pageHtml(documents, "hand")).toContain(">Salut</div>");

		handler(
			{
				type: "text_edit",
				docName: "hand",
				pageIndex: 0,
				elementId: frameId!,
				html: "Texte dans le cadre",
			},
			STUB_WS,
		);
		expect(pageHtml(documents, "hand")).not.toContain("Texte dans le cadre");

		handler(
			{
				type: "element_remove",
				docName: "hand",
				pageIndex: 0,
				elementId: imageId!,
			},
			STUB_WS,
		);
		expect(placedIds(store.loadOne("hand")?.pages[0]?.html ?? "")).toEqual([
			"page",
			frameId,
			textId,
		]);
		dispose();
	});

	it("refuses a missing image, a box outside the page, and a flow element", () => {
		const { store, documents, bus, handler, dispose } = fixture();
		store.saveDoc(
			createDocument({
				name: "hand",
				canvas: {
					format: "A4",
					orientation: "portrait",
					w: 210,
					h: 297,
					bg: "#fff",
				},
				pages: [{ name: "P1", elements: [], html: '<p data-id="flow">x</p>' }],
			}),
		);
		documents.loadAll();
		const toast = vi.fn();
		bus.on("toast", toast);

		handler(
			{
				type: "element_add",
				docName: "hand",
				pageIndex: 0,
				kind: "image",
				asset: "missing.png",
				box,
			},
			STUB_WS,
		);
		handler(
			{
				type: "element_add",
				docName: "hand",
				pageIndex: 0,
				kind: "frame",
				box: { left: 200, top: 0, width: 40, height: 40 },
			},
			STUB_WS,
		);
		handler(
			{
				type: "element_box_set",
				docName: "hand",
				pageIndex: 0,
				elementId: "flow",
				box,
			},
			STUB_WS,
		);
		handler(
			{
				type: "element_remove",
				docName: "hand",
				pageIndex: 0,
				elementId: "flow",
			},
			STUB_WS,
		);

		expect(pageHtml(documents, "hand")).toBe('<p data-id="flow">x</p>');
		expect(toast).toHaveBeenCalledTimes(4);
		expect(toast).toHaveBeenCalledWith(
			expect.objectContaining({ key: "toast_page_edit_refused" }),
		);
		dispose();
	});

	it("refuses every edit on a locked document and element edits on a template-controlled page", () => {
		const { store, documents, bus, handler, dispose } = fixture();
		const placed =
			'<div data-id="frame-1" data-maket-layout="ignore" style="position:absolute;left:10mm;top:10mm;width:20mm;height:20mm"></div>';
		const locked = createDocument({
			name: "locked",
			canvas: {
				format: "A4",
				orientation: "portrait",
				w: 210,
				h: 297,
				bg: "#fff",
			},
			meta: { locked: true },
			pages: [{ name: "P1", elements: [], html: placed }],
		});
		const controlled = createDocument({
			name: "controlled",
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
					html: placed,
					provenance: {
						kind: "template",
						workspaceId: "workspace-1",
						templateDocumentId: "template-1",
						templatePageId: "template-page-1",
					},
				},
			],
		});
		store.saveDocs([locked, controlled]);
		documents.loadAll();
		const toast = vi.fn();
		bus.on("toast", toast);

		for (const docName of ["locked", "controlled"]) {
			handler(
				{ type: "element_add", docName, pageIndex: 0, kind: "frame", box },
				STUB_WS,
			);
			handler(
				{
					type: "element_box_set",
					docName,
					pageIndex: 0,
					elementId: "frame-1",
					box,
				},
				STUB_WS,
			);
			handler(
				{ type: "element_remove", docName, pageIndex: 0, elementId: "frame-1" },
				STUB_WS,
			);
			expect(pageHtml(documents, docName)).toBe(placed);
		}
		handler({ type: "page_add", docName: "locked" }, STUB_WS);
		handler(
			{
				type: "canvas_format_set",
				docName: "locked",
				format: "A5",
				orientation: "portrait",
			},
			STUB_WS,
		);
		expect(documents.resolve("locked")?.pages).toHaveLength(1);
		expect(documents.resolve("locked")?.canvas.format).toBe("A4");

		const keys = toast.mock.calls.map(([event]) => event.key);
		expect(
			keys.filter((key) => key === "toast_document_locked_edit"),
		).toHaveLength(5);
		expect(
			keys.filter((key) => key === "toast_page_template_controlled"),
		).toHaveLength(3);
		dispose();
	});

	it("percent-encodes the library image name in the src of a placed image", () => {
		const { store, documents, handler, assetsDir, dispose } = fixture();
		writeFileSync(
			join(assetsDir, "hero #1?50%.png"),
			Buffer.from([0x89, 0x50]),
		);
		store.saveDoc(makeDoc("hand"));
		documents.loadAll();

		handler(
			{
				type: "element_add",
				docName: "hand",
				pageIndex: 0,
				kind: "image",
				asset: "hero #1?50%.png",
				box,
			},
			STUB_WS,
		);

		expect(pageHtml(documents, "hand")).toContain(
			'src="/assets/hero%20%231%3F50%25.png"',
		);
		dispose();
	});

	it("places elements against the page origin whatever root the agent wrote", () => {
		const { store, documents, handler, dispose } = fixture();
		const pages = {
			flowRoot:
				'<div data-id="page" style="width:210mm;height:297mm;padding:15mm;display:flex"><h1 data-id="title">T</h1></div>',
			offsetRoot:
				'<div data-id="page" style="position:relative;margin:20mm;width:120mm;height:80mm"><h1 data-id="title">T</h1></div>',
			legacyRoot: '<main data-id="p4"><h1 data-id="title">T</h1></main>',
		};
		for (const [name, html] of Object.entries(pages))
			store.saveDoc(
				createDocument({
					name,
					canvas: {
						format: "A4",
						orientation: "portrait",
						w: 210,
						h: 297,
						bg: "#fff",
					},
					pages: [{ name: "P1", elements: [], html }],
				}),
			);
		documents.loadAll();
		for (const name of Object.keys(pages))
			handler(
				{
					type: "element_add",
					docName: name,
					pageIndex: 0,
					kind: "frame",
					box,
				},
				STUB_WS,
			);

		expect(pageHtml(documents, "flowRoot")).toMatch(
			/<h1 data-id="title">T<\/h1><div data-id="frame-[0-9a-f]{8}"[^>]*><\/div><\/div>$/,
		);
		expect(pageHtml(documents, "legacyRoot")).toMatch(
			/<h1 data-id="title">T<\/h1><div data-id="frame-[0-9a-f]{8}"[^>]*><\/div><\/main>$/,
		);
		expect(pageHtml(documents, "offsetRoot")).toMatch(
			/<\/h1><\/div><div data-id="frame-[0-9a-f]{8}"[^>]*><\/div>$/,
		);
		const frameId =
			/data-id="(frame-[0-9a-f]{8})"/.exec(
				pageHtml(documents, "offsetRoot"),
			)?.[1] ?? "";
		handler(
			{
				type: "element_box_set",
				docName: "offsetRoot",
				pageIndex: 0,
				elementId: frameId,
				box: { left: 5, top: 5, width: 10, height: 10 },
			},
			STUB_WS,
		);
		expect(pageHtml(documents, "offsetRoot")).toContain("left:5mm;top:5mm");
		dispose();
	});
});
