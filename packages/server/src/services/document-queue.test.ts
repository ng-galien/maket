import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDocument, type Document, type Store } from "@maket/store";
import { createSQLiteStore } from "@maket/store-sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { decodeBundle, encodeBundleV1 } from "../lib/maket-format.js";
import { createMaketDocTool } from "../tools/documents.js";
import { createMaketHtmlTool } from "../tools/html.js";
import { createMaketPageTool } from "../tools/pages.js";
import { createMaketWorkspaceTool } from "../tools/workspace.js";
import { createAnnotations } from "./annotations.js";
import { createAssetsService } from "./assets.js";
import { createBundleImportService } from "./bundle-import.js";
import { createBus } from "./bus.js";
import { createCollectionCursors } from "./collection-cursor.js";
import { createCollections } from "./collections.js";
import { createDisplayedDocuments } from "./displayed-documents.js";
import { createDocumentStates } from "./document-states.js";
import { createDocuments } from "./documents.js";
import type { LayoutService } from "./layout.js";
import { createPageComposition } from "./page-composition.js";
import { createWsHandler } from "./ws-handler/index.js";

const NO_EXTRA = {} as never;
const canvas = {
	format: "A4",
	orientation: "portrait",
	w: 210,
	h: 297,
	bg: "#fff",
};

function makeDoc(
	name: string,
	pages: Document["pages"] | undefined = undefined,
) {
	return createDocument({
		name,
		canvas,
		meta: { charte: "brand" },
		pages: pages ?? [
			{
				id: "p1",
				name: "P1",
				elements: [],
				html: '<div data-id="a">A</div><div data-id="b">B</div>',
			},
		],
	});
}

/**
 * Hold the next call of `method` on the Store until released; the calls
 * after it run at once. `hold()` resolves once the held call is waiting.
 */
function holdOnce(store: Store, method: "saveDoc" | "loadCharte") {
	const target = store as unknown as Record<
		string,
		(...args: unknown[]) => Promise<unknown>
	>;
	const original = target[method]?.bind(store);
	if (!original) throw new Error(`Store has no ${method}`);
	let next: { gate: Promise<void>; entered: () => void } | null = null;
	let open: () => void = () => {};
	vi.spyOn(target, method).mockImplementation(async (...args: unknown[]) => {
		const held = next;
		next = null;
		if (held) {
			held.entered();
			await held.gate;
		}
		return await original(...args);
	});
	return {
		hold() {
			return new Promise<void>((entered) => {
				next = {
					entered,
					gate: new Promise<void>((resolve) => {
						open = resolve;
					}),
				};
			});
		},
		release() {
			open();
		},
	};
}

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
	for (const cleanup of cleanups.splice(0)) await cleanup();
	vi.restoreAllMocks();
});

function harness() {
	const store = createSQLiteStore(":memory:");
	const bus = createBus();
	const documents = createDocuments({ store });
	const assetsDir = mkdtempSync(join(tmpdir(), "maket-queue-"));
	cleanups.push(async () => {
		await store.close();
		rmSync(assetsDir, { recursive: true, force: true });
	});
	const assets = createAssetsService({ assetsDir });
	const branded = store.saveCharte({ name: "brand", tokens: {} } as never);
	const documentStates = createDocumentStates({ store, documents, bus });
	const documentRenderer = {
		render: async (document: Document) => document,
		renderSettled: async (document: Document) => document,
		stateView: async () => null,
	} as never;
	const collectionCursors = createCollectionCursors({ bus, documents, store });
	const pageComposition = createPageComposition({
		assets,
		bus,
		documentRenderer,
		documents,
		store,
	});
	const layout = {
		measure: vi.fn(async () => ({
			status: "ok",
			text: "",
			overflowIds: [],
			overlapIds: [],
		})),
		check: vi.fn(),
	} as unknown as LayoutService;
	const html = createMaketHtmlTool({
		documents,
		store,
		layout,
		assets,
		documentRenderer,
		collectionCursors,
	});
	const pages = createMaketPageTool({ documents, bus, pageComposition });
	const workspace = createMaketWorkspaceTool({
		documents,
		bus,
		pending: createAnnotations({ bus, store }),
		collectionCursors,
		displayedDocuments: createDisplayedDocuments({ bus }),
	});
	const doc = createMaketDocTool({
		documents,
		bus,
		store,
		config: {} as never,
		bundleExportService: {} as never,
		bundleImportService: {} as never,
		pageComposition,
	});
	const wsHandler = createWsHandler({
		assets,
		bus,
		documentRenderer,
		documentStateMutations: {} as never,
		documentStates,
		documents,
		itemWindows: {} as never,
		pending: {} as never,
		settings: {} as never,
		store,
		structuredWorkspaces: {} as never,
		wsRegistry: { isViewer: () => false } as never,
		pageComposition,
	});
	const patch = (doc: string, page: number, id: string, color: string) =>
		html.handler(
			{ action: "patch", doc, page, ops: [{ id, style: { color } }] },
			NO_EXTRA,
		);
	return {
		ready: branded,
		store,
		bus,
		documents,
		documentStates,
		collectionCursors,
		pageComposition,
		pages,
		workspace,
		doc,
		wsHandler,
		patch,
		writes: holdOnce(store, "saveDoc"),
		charte: holdOnce(store, "loadCharte"),
	};
}

async function storedHtml(store: Store, name: string, pageIndex = 0) {
	return (await store.loadOne(name))?.pages[pageIndex]?.html ?? "";
}

function within<T>(promise: Promise<T>, milliseconds = 3000): Promise<T> {
	return Promise.race([
		promise,
		new Promise<T>((_, reject) =>
			setTimeout(
				() => reject(new Error(`Not settled within ${milliseconds} ms`)),
				milliseconds,
			),
		),
	]);
}

describe("modifications of one document, one after another", () => {
	it("keeps both of two maket_html patches sent together on the same page", async () => {
		const { ready, store, documents, patch, charte } = harness();
		await ready;
		await documents.create(makeDoc("d"));
		const reached = charte.hold();
		const first = patch("d", 1, "a", "red");
		await reached;
		const second = await patch("d", 1, "b", "blue");
		charte.release();
		const results = [await within(first), second];
		expect(results.map((result) => result.isError)).toEqual([
			undefined,
			undefined,
		]);
		const html = await storedHtml(store, "d");
		expect(html).toMatch(/style="color:red" data-id="a"/);
		expect(html).toMatch(/style="color:blue" data-id="b"/);
		expect((await documents.resolveOrLoad("d"))?.pages[0]?.html).toBe(html);
	});

	it("keeps both a maket_html patch and a text_edit of the application sent together", async () => {
		const { ready, store, documents, patch, wsHandler, charte } = harness();
		await ready;
		await documents.create(makeDoc("d"));
		const reached = charte.hold();
		const patched = patch("d", 1, "a", "red");
		await reached;
		await wsHandler(
			{
				type: "text_edit",
				docName: "d",
				elementId: "b",
				html: "Edited",
				pageIndex: 0,
			},
			{} as never,
		);
		charte.release();
		expect((await within(patched)).isError).toBeUndefined();
		const html = await storedHtml(store, "d");
		expect(html).toMatch(/style="color:red" data-id="a"/);
		expect(html).toContain(">Edited</div>");
	});

	it("refuses with the lock message, and writes nothing, a patch that waited behind a lock", async () => {
		const { ready, store, documents, patch, workspace, charte } = harness();
		await ready;
		await documents.create(makeDoc("d"));
		const reached = charte.hold();
		const patched = patch("d", 1, "a", "red");
		await reached;
		await workspace.handler(
			{ action: "lock", doc: "d", locked: true },
			NO_EXTRA,
		);
		charte.release();
		const result = await within(patched);
		expect(result.isError).toBe(true);
		expect(JSON.stringify(result.content)).toContain(
			'Document \\"d\\" is locked',
		);
		expect(await storedHtml(store, "d")).not.toContain("color:red");
		expect((await store.loadOne("d"))?.meta.locked).toBe(true);
	});

	it("applies a patch of page 3 that waited behind the removal of page 1 to the page it aimed at, now page 2", async () => {
		const { ready, store, documents, patch, pages, charte } = harness();
		await ready;
		await documents.create(
			makeDoc("d", [
				{ id: "p1", elements: [], html: '<p data-id="x">one</p>' },
				{ id: "p2", elements: [], html: '<p data-id="x">two</p>' },
				{ id: "p3", elements: [], html: '<p data-id="x">three</p>' },
			]),
		);
		const reached = charte.hold();
		const patched = patch("d", 3, "x", "red");
		await reached;
		await pages.handler({ action: "remove", doc: "d", page: 1 }, NO_EXTRA);
		charte.release();
		expect((await within(patched)).isError).toBeUndefined();
		const stored = await store.loadOne("d");
		expect(stored?.pages.map((page) => page.id)).toEqual(["p2", "p3"]);
		expect(stored?.pages[1]?.html).toContain("color:red");
		expect(stored?.pages[0]?.html).not.toContain("color:red");
	});

	it("refuses with the missing page message, and writes nothing, a patch whose page was removed while it waited", async () => {
		const { ready, store, documents, patch, pages, charte } = harness();
		await ready;
		await documents.create(
			makeDoc("d", [
				{ id: "p1", elements: [], html: '<p data-id="x">one</p>' },
				{ id: "p2", elements: [], html: '<p data-id="x">two</p>' },
				{ id: "p3", elements: [], html: '<p data-id="x">three</p>' },
			]),
		);
		const reached = charte.hold();
		const patched = patch("d", 3, "x", "red");
		await reached;
		await pages.handler({ action: "remove", doc: "d", page: 3 }, NO_EXTRA);
		charte.release();
		const result = await within(patched);
		expect(result.isError).toBe(true);
		expect(JSON.stringify(result.content)).toContain(
			"Page 3 not found (2 pages)",
		);
		const stored = await store.loadOne("d");
		expect(stored?.pages.map((page) => page.id)).toEqual(["p1", "p2"]);
		expect(JSON.stringify(stored?.pages)).not.toContain("color:red");
	});

	it("applies a modification that waited behind a rename to the same document under its new name", async () => {
		const { ready, store, documents, patch, charte } = harness();
		await ready;
		await documents.create(makeDoc("d"));
		const reached = charte.hold();
		const patched = patch("d", 1, "a", "red");
		await reached;
		await documents.rename("d", "renamed");
		charte.release();
		expect((await within(patched)).isError).toBeUndefined();
		expect(await store.loadOne("d")).toBeNull();
		expect(await storedHtml(store, "renamed")).toContain("color:red");
	});

	it("writes nothing and answers as for an unknown document a modification that waited behind a deletion", async () => {
		const { ready, store, documents, patch, charte } = harness();
		await ready;
		await documents.create(makeDoc("d"));
		const reached = charte.hold();
		const patched = patch("d", 1, "a", "red");
		await reached;
		await documents.delete("d");
		charte.release();
		const result = await within(patched);
		expect(result.isError).toBe(true);
		expect(JSON.stringify(result.content)).toContain(
			'Document \\"d\\" not found',
		);
		expect(await store.loadOne("d")).toBeNull();
	});

	it("refuses with the lock message, and writes nothing, a maket_doc rename or delete that waited behind a lock", async () => {
		const { ready, store, documents, doc, workspace, writes } = harness();
		await ready;
		await documents.create(makeDoc("d"));
		await documents.create(makeDoc("other"));
		for (const action of [
			{ action: "rename", doc: "d", name: "renamed" },
			{ action: "delete", doc: "d" },
		]) {
			await documents.change("d", (document) => {
				document.meta.locked = false;
			});
			const reached = writes.hold();
			const blocking = documents.change("d", (document) => {
				document.meta.teamNotes = action.action;
			});
			await reached;
			const locking = workspace.handler(
				{ action: "lock", doc: "d", locked: true },
				NO_EXTRA,
			);
			const acting = doc.handler(action, NO_EXTRA);
			writes.release();
			const [, , result] = await within(
				Promise.all([blocking, locking, acting]),
			);
			expect(result.isError).toBe(true);
			expect(JSON.stringify(result.content)).toContain(
				'Document \\"d\\" is locked',
			);
			expect(await store.loadOne("d")).not.toBeNull();
			expect(await store.loadOne("renamed")).toBeNull();
		}
	});

	it("refuses with the lock toast, and writes nothing, a rename or delete of the application that waited behind a lock", async () => {
		const { ready, store, bus, documents, workspace, wsHandler, writes } =
			harness();
		await ready;
		await documents.create(makeDoc("d"));
		await documents.create(makeDoc("other"));
		const toasts: string[] = [];
		bus.on("toast", (toast) => {
			toasts.push(toast.key);
		});
		for (const message of [
			{ type: "rename_document", name: "d", newName: "renamed" },
			{ type: "delete_document", name: "d" },
		] as const) {
			await documents.change("d", (document) => {
				document.meta.locked = false;
			});
			const reached = writes.hold();
			const blocking = documents.change("d", (document) => {
				document.meta.teamNotes = message.type;
			});
			await reached;
			const locking = workspace.handler(
				{ action: "lock", doc: "d", locked: true },
				NO_EXTRA,
			);
			const acting = wsHandler(message, {} as never);
			writes.release();
			await within(Promise.all([blocking, locking, acting]));
			expect(await store.loadOne("d")).not.toBeNull();
			expect(await store.loadOne("renamed")).toBeNull();
		}
		expect(toasts).toEqual(
			expect.arrayContaining([
				"toast_document_locked_rename",
				"toast_document_locked_delete",
			]),
		);
	});

	it("ends the state initialization of a document and a modification sent together with the document state-backed and modified", async () => {
		const { ready, store, documents, documentStates, writes } = harness();
		await ready;
		await documents.create(
			makeDoc("d", [
				{ id: "p1", elements: [], html: '<h1 data-id="t">Title</h1>' },
			]),
		);
		const reached = writes.hold();
		const modified = documents.change("d", (document) => {
			document.meta.teamNotes = "kept";
		});
		await reached;
		const initialized = documentStates.initialize(
			"d",
			{ type: "object", properties: { title: { type: "string" } } },
			{ title: "Hello" },
		);
		writes.release();
		await within(Promise.all([modified, initialized]));
		const stored = await store.loadOne("d");
		expect(stored?.dataModel).toBe("state");
		expect(stored?.meta.teamNotes).toBe("kept");
		expect((await documents.resolveOrLoad("d"))?.dataModel).toBe("state");
	});
});

describe("modifications of several documents with searches, one exclusive operation at a time", () => {
	it("ends every operation: patches of two documents that each trigger the cursor reconciliation, a category move beside a modification, an import beside a modification and a search", async () => {
		const {
			ready,
			store,
			bus,
			documents,
			collectionCursors,
			documentStates,
			pageComposition,
			writes,
		} = harness();
		await ready;
		await createCollections({ bus, documents, store }).save({
			name: "clients",
			schema: { type: "object", properties: { name: { type: "string" } } },
			members: [{ id: "m1", position: 0, data: { name: "Ada" } }],
		} as never);
		for (const name of ["left", "right"])
			await documents.create(
				createDocument({
					name,
					category: name === "left" ? "Moved/Left" : "general",
					canvas,
					pages: [
						{
							id: `${name}-page`,
							elements: [],
							html: '<div data-id="a">A</div>',
							collection: { name: "clients" },
						},
					],
				}),
			);
		await collectionCursors.load();
		await collectionCursors.set("left", 0, {
			mode: "rendered",
			memberId: "m1",
		});
		await collectionCursors.set("right", 0, {
			mode: "rendered",
			memberId: "m1",
		});
		const bundle = await decodeBundle(
			encodeBundleV1([makeDoc("imported")], []),
		);
		const importAssetsDir = mkdtempSync(join(tmpdir(), "maket-import-"));
		cleanups.push(() =>
			rmSync(importAssetsDir, { recursive: true, force: true }),
		);
		const imports = createBundleImportService({
			documents,
			documentStates,
			store,
			bus,
			config: { ASSETS_DIR: importAssetsDir } as never,
		});
		const reached = writes.hold();
		const operations = [
			pageComposition.editElementHtml("left", 0, "a", "Left"),
		];
		await reached;
		operations.push(
			pageComposition.editElementHtml("right", 0, "a", "Right"),
			documents
				.moveCategory("Moved", "Elsewhere")
				.then(() => ({ ok: true }) as never),
			documents
				.change("right", (document) => {
					document.meta.teamNotes = "beside";
				})
				.then(() => ({ ok: true }) as never),
			imports.restore(bundle).then(() => ({ ok: true }) as never),
			store.listDocumentNames().then(() => ({ ok: true }) as never),
		);
		writes.release();
		const results = await within(Promise.all(operations));
		expect(results.every((result) => result.ok)).toBe(true);
		expect(await storedHtml(store, "left")).toContain(">Left</div>");
		expect(await storedHtml(store, "right")).toContain(">Right</div>");
		expect((await store.loadOne("right"))?.meta.teamNotes).toBe("beside");
		expect((await store.loadOne("left"))?.category).toBe("Elsewhere/Left");
		expect(await store.loadOne("imported")).not.toBeNull();
	});

	it("puts through the queue a task started inside an exclusive operation that goes on after its end", async () => {
		const { ready, store, documents, writes } = harness();
		await ready;
		await documents.create(makeDoc("d"));
		let resume: () => void = () => {};
		const resumed = new Promise<void>((resolve) => {
			resume = resolve;
		});
		let detached: Promise<unknown> = Promise.resolve();
		await documents.exclusive(async () => {
			detached = resumed.then(() =>
				documents.change("d", (document) => {
					document.meta.teamNotes = "detached";
				}),
			);
		});
		const reached = writes.hold();
		const blocking = documents.change("d", (document) => {
			document.meta.designNotes = "blocking";
		});
		await reached;
		resume();
		let settled = false;
		const tracked = detached.then(() => {
			settled = true;
		});
		await new Promise((resolve) => setTimeout(resolve, 30));
		expect(settled).toBe(false);
		writes.release();
		await within(Promise.all([blocking, tracked]));
		const stored = await store.loadOne("d");
		expect(stored?.meta.teamNotes).toBe("detached");
		expect(stored?.meta.designNotes).toBe("blocking");
	});
});
