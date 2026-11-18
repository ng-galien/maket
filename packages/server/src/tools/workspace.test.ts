import type { Document, Store } from "@maket/store";
import { createDocument } from "@maket/store";
import { createSQLiteStore } from "@maket/store-sqlite";
import { describe, expect, it, vi } from "vitest";
import { registerServerEvents } from "../server-events.js";
import {
	type Annotations,
	createAnnotations,
} from "../services/annotations.js";
import { createBus } from "../services/bus.js";
import { createCollectionCursors } from "../services/collection-cursor.js";
import { createDisplayedDocuments } from "../services/displayed-documents.js";
import { createDocuments } from "../services/documents.js";
import { createMaketWorkspaceTool, workspacePack } from "./workspace.js";

async function fixture() {
	const store = createSQLiteStore(":memory:");
	const bus = createBus();
	const documents = createDocuments({ store });
	const pending = createAnnotations({ bus, store });
	const collectionCursors = createCollectionCursors({
		bus,
		documents,
		store,
	});
	return { store, bus, documents, pending, collectionCursors };
}

async function seedAnnotations(
	store: Store,
	annotations: Annotations,
	messages: Parameters<Annotations["create"]>[0][],
) {
	for (const docName of new Set(messages.map((message) => message.docName))) {
		if (docName && !(await store.loadOne(docName)))
			await store.saveDoc(makeDoc(docName));
	}
	for (const message of messages) await annotations.create(message);
}

const NO_EXTRA = {} as any;

function makeDoc(name: string, pageCount = 1) {
	const pages = Array.from({ length: pageCount }, (_, i) => ({
		name: `P${i + 1}`,
		elements: [],
		html: `<div data-id="e${i}">x</div>`,
	}));
	return createDocument({
		name,
		canvas: {
			format: "A4",
			orientation: "portrait",
			w: 210,
			h: 297,
			bg: "#fff",
		},
		pages,
	});
}

describe("workspacePack — registration", () => {
	it("declares id and deps", () => {
		expect(workspacePack.id).toBe("workspace");
		expect(workspacePack.requires).toEqual(
			expect.arrayContaining(["documents", "bus", "pending"]),
		);
		expect(workspacePack.declaresTools).toEqual(["maket_workspace"]);
	});
});

describe("maket_workspace — action=focus", () => {
	it("sets the active page and emits document:focused", async () => {
		const { store, bus, documents, pending, collectionCursors } =
			await fixture();
		await store.saveDoc(makeDoc("d", 3));
		const focused = vi.fn();
		bus.on("document:focused", focused);

		const tool = createMaketWorkspaceTool({
			bus,
			documents,
			pending,
			collectionCursors,
			displayedDocuments: createDisplayedDocuments({ bus }),
		});
		const res = await tool.handler(
			{ action: "focus", doc: "d", page: 2 },
			NO_EXTRA,
		);
		expect(res.isError).toBeUndefined();
		expect((await documents.resolveOrLoad("d"))?.activePage).toBe(1);
		expect(focused).toHaveBeenCalledWith({ docName: "d" });
		await store.close();
	});

	it("opens the application on the page focused, on a document released from memory and during a concurrent modification, without moving it in the library", async () => {
		const store = createSQLiteStore(":memory:");
		const bus = createBus();
		const documents = createDocuments({
			store,
			config: { DOCUMENT_CACHE_SIZE: 1 },
		});
		const pending = createAnnotations({ bus, store });
		const collectionCursors = createCollectionCursors({
			bus,
			documents,
			store,
		});
		const broadcast = vi.fn();
		registerServerEvents({
			bus,
			collections: { loadAll: () => [] } as never,
			collectionCursors,
			documents,
			documentRenderer: {
				render: async (doc: Document) => doc,
				stateView: async () => null,
			} as never,
			itemWindows: {} as never,
			mermaidDiagrams: {
				refreshCharte: async () => ({ docNames: [], errors: [] }),
				refreshDocument: async () => ({ docNames: [], errors: [] }),
			},
			structuredWorkspaces: { listViews: () => [] } as never,
			wsRegistry: { broadcast } as never,
			pending,
			store,
		});
		await store.saveDoc(makeDoc("focused", 3));
		await store.saveDoc(makeDoc("later"));
		const tool = createMaketWorkspaceTool({
			bus,
			documents,
			pending,
			collectionCursors,
			displayedDocuments: createDisplayedDocuments({ bus }),
		});
		await documents.resolveOrLoad("focused");
		await documents.resolveOrLoad("later");
		const focusedStates = () =>
			broadcast.mock.calls
				.map(([message]) => message)
				.filter(
					(message) =>
						message.type === "state" && message.doc?.name === "focused",
				)
				.map((message) => message.doc.activePage);
		const first = await tool.handler(
			{ action: "focus", doc: "focused", page: 2 },
			NO_EXTRA,
		);
		expect(first.isError).toBeUndefined();
		expect(focusedStates()).toEqual([1]);
		expect((await store.loadOne("focused"))?.activePage).toBe(1);
		const saveDoc = store.saveDoc.bind(store);
		let release: () => void = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		vi.spyOn(store, "saveDoc").mockImplementationOnce(async (document) => {
			await held;
			await saveDoc(document);
		});
		const modification = documents.change("focused", (document) => {
			document.meta.teamNotes = "concurrent";
		});
		await new Promise((resolve) => setTimeout(resolve, 10));
		const second = tool.handler(
			{ action: "focus", doc: "focused", page: 3 },
			NO_EXTRA,
		);
		release();
		await modification;
		expect((await second).isError).toBeUndefined();
		expect(focusedStates().at(-1)).toBe(2);
		const stored = await store.loadOne("focused");
		expect([stored?.activePage, stored?.meta.teamNotes]).toEqual([
			2,
			"concurrent",
		]);
		vi.restoreAllMocks();
		await store.close();
	});

	it("leaves the last save and the place in the library of a focused document unchanged", async () => {
		const { store, bus, documents, pending, collectionCursors } =
			await fixture();
		await store.saveDoc(makeDoc("focused", 2));
		await store.saveDoc(makeDoc("later"));
		const before = {
			updatedAt: (await store.listTimestamps()).get("focused"),
			order: (await documents.list()).map((entry) => entry.name),
		};
		const tool = createMaketWorkspaceTool({
			bus,
			documents,
			pending,
			collectionCursors,
			displayedDocuments: createDisplayedDocuments({ bus }),
		});
		await tool.handler({ action: "focus", doc: "focused", page: 2 }, NO_EXTRA);
		expect((await store.listTimestamps()).get("focused")).toBe(
			before.updatedAt,
		);
		expect((await documents.list()).map((entry) => entry.name)).toEqual(
			before.order,
		);
		await store.close();
	});

	it("errors when the document is missing", async () => {
		const { store, bus, documents, pending, collectionCursors } =
			await fixture();
		const tool = createMaketWorkspaceTool({
			bus,
			documents,
			pending,
			collectionCursors,
			displayedDocuments: createDisplayedDocuments({ bus }),
		});
		const res = await tool.handler(
			{ action: "focus", doc: "ghost", page: 1 },
			NO_EXTRA,
		);
		expect(res.isError).toBe(true);
		await store.close();
	});

	it("errors when the page is out of range", async () => {
		const { store, bus, documents, pending, collectionCursors } =
			await fixture();
		await store.saveDoc(makeDoc("d", 2));
		const tool = createMaketWorkspaceTool({
			bus,
			documents,
			pending,
			collectionCursors,
			displayedDocuments: createDisplayedDocuments({ bus }),
		});
		const res = await tool.handler(
			{ action: "focus", doc: "d", page: 99 },
			NO_EXTRA,
		);
		expect(res.isError).toBe(true);
		await store.close();
	});

	it("rejects non-integer page numbers at schema level", async () => {
		const { store, bus, documents, pending, collectionCursors } =
			await fixture();
		const tool = createMaketWorkspaceTool({
			bus,
			documents,
			pending,
			collectionCursors,
			displayedDocuments: createDisplayedDocuments({ bus }),
		});
		await expect(
			tool.handler({ action: "focus", doc: "d", page: 1.5 }, NO_EXTRA),
		).rejects.toThrow();
		await store.close();
	});

	it("errors when required args are missing", async () => {
		const { store, bus, documents, pending, collectionCursors } =
			await fixture();
		const tool = createMaketWorkspaceTool({
			bus,
			documents,
			pending,
			collectionCursors,
			displayedDocuments: createDisplayedDocuments({ bus }),
		});
		const res = await tool.handler({ action: "focus" }, NO_EXTRA);
		expect(res.isError).toBe(true);
		await store.close();
	});
});

describe("maket_workspace — action=state", () => {
	it("describes format, pages, charte", async () => {
		const { store, bus, documents, pending, collectionCursors } =
			await fixture();
		const d = makeDoc("d", 2);
		d.meta.charte = "brand";
		await store.saveDoc(d);
		const tool = createMaketWorkspaceTool({
			bus,
			documents,
			pending,
			collectionCursors,
			displayedDocuments: createDisplayedDocuments({ bus }),
		});
		const res = await tool.handler({ action: "state", doc: "d" }, NO_EXTRA);
		expect(res.isError).toBeUndefined();
		const txt = (res.content[0] as any).text as string;
		expect(txt).toMatch(/Document: "d"/);
		expect(txt).toMatch(/Charte: brand/);
		expect(txt).toMatch(/Pages \(2\)/);
		await store.close();
	});

	it("errors when the document is missing", async () => {
		const { store, bus, documents, pending, collectionCursors } =
			await fixture();
		const tool = createMaketWorkspaceTool({
			bus,
			documents,
			pending,
			collectionCursors,
			displayedDocuments: createDisplayedDocuments({ bus }),
		});
		const res = await tool.handler({ action: "state", doc: "ghost" }, NO_EXTRA);
		expect(res.isError).toBe(true);
		await store.close();
	});
});

describe("maket_workspace — action=lock", () => {
	it("toggles meta.locked and persists", async () => {
		const { store, bus, documents, pending, collectionCursors } =
			await fixture();
		await store.saveDoc(makeDoc("doc"));
		const metaUpdated = vi.fn();
		bus.on("meta:updated", metaUpdated);

		const tool = createMaketWorkspaceTool({
			bus,
			documents,
			pending,
			collectionCursors,
			displayedDocuments: createDisplayedDocuments({ bus }),
		});
		const lockRes = await tool.handler(
			{ action: "lock", doc: "doc", locked: true },
			NO_EXTRA,
		);
		expect(lockRes.isError).toBeUndefined();
		expect((await documents.resolveOrLoad("doc"))?.meta.locked).toBe(true);
		expect((await store.loadOne("doc"))?.meta.locked).toBe(true);
		expect(metaUpdated).toHaveBeenCalledWith({ docName: "doc" });

		const unlockRes = await tool.handler(
			{ action: "lock", doc: "doc", locked: false },
			NO_EXTRA,
		);
		expect(unlockRes.isError).toBeUndefined();
		expect((await documents.resolveOrLoad("doc"))?.meta.locked).toBe(false);
		await store.close();
	});

	it("toggles when locked is omitted", async () => {
		const { store, bus, documents, pending, collectionCursors } =
			await fixture();
		await store.saveDoc(makeDoc("doc"));
		const tool = createMaketWorkspaceTool({
			bus,
			documents,
			pending,
			collectionCursors,
			displayedDocuments: createDisplayedDocuments({ bus }),
		});

		await tool.handler({ action: "lock", doc: "doc" }, NO_EXTRA);
		expect((await documents.resolveOrLoad("doc"))?.meta.locked).toBe(true);
		await tool.handler({ action: "lock", doc: "doc" }, NO_EXTRA);
		expect((await documents.resolveOrLoad("doc"))?.meta.locked).toBe(false);
		await store.close();
	});

	it("errors when the document is missing", async () => {
		const { store, bus, documents, pending, collectionCursors } =
			await fixture();
		const tool = createMaketWorkspaceTool({
			bus,
			documents,
			pending,
			collectionCursors,
			displayedDocuments: createDisplayedDocuments({ bus }),
		});
		const res = await tool.handler(
			{ action: "lock", doc: "ghost", locked: true },
			NO_EXTRA,
		);
		expect(res.isError).toBe(true);
		await store.close();
	});
});

describe("maket_workspace — action=list_messages", () => {
	it("returns only the exact document's annotations when a scope is supplied", async () => {
		const { store, bus, documents, pending, collectionCursors } =
			await fixture();
		await seedAnnotations(store, pending, [
			{
				id: "mine",
				docName: "alpha",
				type: "note",
				elementId: "text",
				pageIndex: 0,
				text: "Clarify this",
			},
			{ id: "other", docName: "beta", text: "Unrelated" },
			{ id: "workspace", text: "Workspace request" },
		]);
		const tool = createMaketWorkspaceTool({
			bus,
			documents,
			pending,
			collectionCursors,
			displayedDocuments: createDisplayedDocuments({ bus }),
		});
		const result = await tool.handler(
			{ action: "list_messages", doc: "alpha" },
			NO_EXTRA,
		);
		expect(JSON.parse((result.content[0] as { text: string }).text)).toEqual([
			expect.objectContaining({
				id: "mine",
				docName: "alpha",
				elementId: "text",
				pageIndex: 0,
			}),
		]);
		expect(result.structuredContent).toEqual({
			messages: [
				expect.objectContaining({
					id: "mine",
					docName: "alpha",
					elementId: "text",
					pageIndex: 0,
				}),
			],
		});
		expect(await pending.all()).toHaveLength(3);
		await store.close();
	});
	it("shows the agent the current text of an edited note with its edit flag and time", async () => {
		const { store, bus, documents, pending, collectionCursors } =
			await fixture();
		await seedAnnotations(store, pending, [
			{
				id: "edited",
				docName: "alpha",
				type: "note",
				pageIndex: 0,
				text: "First wording",
				ts: 10,
			},
		]);
		await pending.edit("edited", "Current wording");
		const tool = createMaketWorkspaceTool({
			bus,
			documents,
			pending,
			collectionCursors,
			displayedDocuments: createDisplayedDocuments({ bus }),
		});
		const result = await tool.handler(
			{ action: "list_messages", doc: "alpha" },
			NO_EXTRA,
		);
		expect(result.structuredContent).toEqual({
			messages: [
				{
					id: "edited",
					docName: "alpha",
					pageIndex: 0,
					type: "note",
					text: "Current wording",
					ts: 10,
					edited: true,
					editedAt: expect.any(Number),
				},
			],
		});
		await store.close();
	});
	it("returns the empty sentinel when nothing is queued", async () => {
		const { store, bus, documents, pending, collectionCursors } =
			await fixture();
		const tool = createMaketWorkspaceTool({
			bus,
			documents,
			pending,
			collectionCursors,
			displayedDocuments: createDisplayedDocuments({ bus }),
		});
		const res = await tool.handler({ action: "list_messages" }, NO_EXTRA);
		expect((res.content[0] as any).text).toMatch(/No pending messages/);
		expect(res.structuredContent).toEqual({ messages: [] });
		await store.close();
	});

	it("does not require a document scope", async () => {
		const { store, bus, documents, pending, collectionCursors } =
			await fixture();
		await seedAnnotations(store, pending, [
			{ id: "d1", docName: "alpha", text: "fix this" },
		]);
		const tool = createMaketWorkspaceTool({
			bus,
			documents,
			pending,
			collectionCursors,
			displayedDocuments: createDisplayedDocuments({ bus }),
		});
		const res = await tool.handler({ action: "list_messages" }, NO_EXTRA);
		expect(res.isError).toBeUndefined();
		expect((res.content[0] as any).text).toMatch(/alpha/);
		await store.close();
	});

	it("returns every pending message across both buckets in one call", async () => {
		const { store, bus, documents, pending, collectionCursors } =
			await fixture();
		await seedAnnotations(store, pending, [
			{ id: "w1", type: "classify-images", text: "new uploads" },
			{ id: "d1", docName: "alpha", text: "fix this" },
			{ id: "d2", docName: "beta", type: "delete" },
		]);
		const tool = createMaketWorkspaceTool({
			bus,
			documents,
			pending,
			collectionCursors,
			displayedDocuments: createDisplayedDocuments({ bus }),
		});
		const res = await tool.handler({ action: "list_messages" }, NO_EXTRA);
		const out = (res.content[0] as any).text as string;
		expect(out).toMatch(/w1/);
		expect(out).toMatch(/d1/);
		expect(out).toMatch(/d2/);
		await store.close();
	});
});

describe("maket_workspace — action=ack_messages", () => {
	it("removes doc-scoped pending and emits messages:acked", async () => {
		const { store, bus, documents, pending, collectionCursors } =
			await fixture();
		await seedAnnotations(store, pending, [
			{ id: "m1", docName: "d", text: "hi" },
			{ id: "m2", docName: "d", text: "ho" },
		]);

		const listener = vi.fn();
		bus.on("messages:acked", listener);

		const tool = createMaketWorkspaceTool({
			bus,
			documents,
			pending,
			collectionCursors,
			displayedDocuments: createDisplayedDocuments({ bus }),
		});
		const res = await tool.handler(
			{ action: "ack_messages", ids: ["m1"] },
			NO_EXTRA,
		);
		expect(res.isError).toBeUndefined();
		expect(listener).toHaveBeenCalledWith({ ids: ["m1"] });
		expect((await pending.forDoc("d")).map((m) => m.id)).toEqual(["m2"]);
		await store.close();
	});

	it("acks across workspace and doc buckets in one call", async () => {
		const { store, bus, documents, pending, collectionCursors } =
			await fixture();
		await seedAnnotations(store, pending, [
			{ id: "d1", docName: "d", text: "doc msg" },
			{ id: "w1", type: "classify-images" },
		]);
		const listener = vi.fn();
		bus.on("messages:acked", listener);

		const tool = createMaketWorkspaceTool({
			bus,
			documents,
			pending,
			collectionCursors,
			displayedDocuments: createDisplayedDocuments({ bus }),
		});
		const res = await tool.handler(
			{ action: "ack_messages", ids: ["d1", "w1"] },
			NO_EXTRA,
		);
		expect(res.isError).toBeUndefined();
		expect(await pending.forDoc("d")).toEqual([]);
		expect(await pending.forWorkspace()).toEqual([]);
		expect(listener).toHaveBeenCalledWith({
			ids: expect.arrayContaining(["d1", "w1"]),
		});
		await store.close();
	});

	it("errors when ids is missing", async () => {
		const { store, bus, documents, pending, collectionCursors } =
			await fixture();
		const tool = createMaketWorkspaceTool({
			bus,
			documents,
			pending,
			collectionCursors,
			displayedDocuments: createDisplayedDocuments({ bus }),
		});
		const res = await tool.handler({ action: "ack_messages" }, NO_EXTRA);
		expect(res.isError).toBe(true);
		await store.close();
	});

	it("reports no-match when every id is unknown", async () => {
		const { store, bus, documents, pending, collectionCursors } =
			await fixture();
		await seedAnnotations(store, pending, [
			{ id: "m1", docName: "d", text: "hi" },
		]);

		const listener = vi.fn();
		bus.on("messages:acked", listener);

		const tool = createMaketWorkspaceTool({
			bus,
			documents,
			pending,
			collectionCursors,
			displayedDocuments: createDisplayedDocuments({ bus }),
		});
		const res = await tool.handler(
			{ action: "ack_messages", ids: ["ghost"] },
			NO_EXTRA,
		);
		expect(res.isError).toBe(true);
		expect((res.content[0] as any).text).toMatch(/No matches/);
		expect((await pending.forDoc("d")).length).toBe(1);
		expect(listener).not.toHaveBeenCalled();
		await store.close();
	});

	it("reports partial match with unknown ids flagged", async () => {
		const { store, bus, documents, pending, collectionCursors } =
			await fixture();
		await seedAnnotations(store, pending, [
			{ id: "m1", docName: "d", text: "hi" },
			{ id: "m2", docName: "d", text: "ho" },
		]);
		const listener = vi.fn();
		bus.on("messages:acked", listener);

		const tool = createMaketWorkspaceTool({
			bus,
			documents,
			pending,
			collectionCursors,
			displayedDocuments: createDisplayedDocuments({ bus }),
		});
		const res = await tool.handler(
			{ action: "ack_messages", ids: ["m1", "ghost"] },
			NO_EXTRA,
		);
		expect(res.isError).toBeUndefined();
		const out = (res.content[0] as any).text as string;
		expect(out).toMatch(/Acknowledged 1 of 2/);
		expect(out).toMatch(/unknown id\(s\) ignored: ghost/);
		expect(listener).toHaveBeenCalledWith({ ids: ["m1"] });
		expect((await pending.forDoc("d")).length).toBe(1);
		await store.close();
	});
});
