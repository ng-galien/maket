import { createDocument } from "@maket/store";
import { createSQLiteStore } from "@maket/store-sqlite";
import { describe, expect, it, vi } from "vitest";
import { createBus } from "../services/bus.js";
import { createDocumentStates } from "../services/document-states.js";
import { createDocuments } from "../services/documents.js";
import { createPageComposition } from "../services/page-composition.js";
import { createStateRenderer } from "../services/state-renderer.js";
import { createMaketPageTool, pagesPack } from "./pages.js";

function compositionFor(
	store: ReturnType<typeof createSQLiteStore>,
	bus: ReturnType<typeof createBus>,
	documents: ReturnType<typeof createDocuments>,
) {
	return createPageComposition({
		assets: { exists: () => true },
		bus,
		documentRenderer: { render: async (doc) => doc },
		documents,
		store,
	});
}

function fixture() {
	const store = createSQLiteStore(":memory:");
	const bus = createBus();
	const documents = createDocuments({ store });
	return { store, bus, documents };
}

const NO_EXTRA = {} as any;

function makeDoc(name: string, pageCount = 1) {
	const pages = Array.from({ length: pageCount }, (_, i) => ({
		name: `P${i + 1}`,
		elements: [],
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

describe("pagesPack — registration", () => {
	it("declares id and deps", () => {
		expect(pagesPack.id).toBe("pages");
		expect(pagesPack.requires).toEqual(
			expect.arrayContaining(["documents", "bus"]),
		);
	});
});

describe("maket_page — action=add", () => {
	it("replaces an embedded question without losing its shell or answers, and rejects invalid replacements atomically", async () => {
		const { store, bus, documents } = fixture();
		const doc = makeDoc("refinement");
		const html =
			'<main data-id="page"><h1 data-id="subject">{{ state.subject }}</h1><ol data-id="history">{{#state.answers}}<li data-id="answer">{{ . }}</li>{{/state.answers}}</ol><section data-id="current"><!--maket-json-form--></section></main>';
		const firstPage = doc.pages[0];
		if (!firstPage) throw new Error("Missing fixture page");
		firstPage.html = html;
		await store.saveDoc(doc);
		await documents.loadAll();
		const states = createDocumentStates({ store, bus, documents });
		await states.initialize(
			"refinement",
			{
				type: "object",
				properties: {
					subject: { type: "string" },
					answers: { type: "array", items: { type: "string" } },
					choice: { type: "string", enum: ["Developers", "Managers"] },
					note: { type: "string" },
				},
			},
			{ subject: "Portfolio", answers: [], choice: "Developers", note: "" },
		);
		const tool = createMaketPageTool({
			bus,
			documents,
			pageComposition: compositionFor(store, bus, documents),
		});
		const first = {
			uischema: {
				type: "Control",
				scope: "#/properties/choice",
				options: { format: "radio" },
			},
		};
		const second = {
			uischema: {
				type: "Control",
				scope: "#/properties/note",
				options: { multi: true },
			},
		};
		expect(
			(
				await tool.handler(
					{ action: "set_form", doc: "refinement", page: 1, json_forms: first },
					NO_EXTRA,
				)
			).isError,
		).toBeUndefined();
		await states.patchTerminal("refinement", 1, {
			op: "replace",
			path: "/choice",
			value: "Managers",
		});
		await states.patch("refinement", 2, [
			{ op: "replace", path: "/answers", value: ["Managers"] },
		]);
		expect(
			(
				await tool.handler(
					{
						action: "set_form",
						doc: "refinement",
						page: 1,
						json_forms: second,
					},
					NO_EXTRA,
				)
			).isError,
		).toBeUndefined();
		const saved = await store.loadOne("refinement");
		if (!saved) throw new Error("Missing saved document");
		expect(saved.pages[0]?.html).toBe(html);
		expect(saved.pages[0]?.jsonForms).toEqual(second);
		const renderer = createStateRenderer({ documentStates: states });
		const loaded = documents.resolve("refinement");
		if (!loaded) throw new Error("Missing loaded document");
		const rendered = (await renderer.render(loaded)).pages[0]?.html ?? "";
		expect(rendered).toContain("Portfolio");
		expect(rendered).toContain("Managers</li>");
		expect(rendered).toContain("<textarea");
		expect(rendered).not.toContain('type="radio"');
		expect(rendered.indexOf("Managers</li>")).toBeLessThan(
			rendered.indexOf("<textarea"),
		);
		// An obsolete control cannot write once its form is replaced.
		await expect(
			states.patchTerminal("refinement", 3, {
				op: "replace",
				path: "/choice",
				value: "Developers",
			}),
		).rejects.toThrow();
		const invalid = await tool.handler(
			{
				action: "set_form",
				doc: "refinement",
				page: 1,
				json_forms: {
					uischema: { type: "Control", scope: "#/properties/missing" },
				},
			},
			NO_EXTRA,
		);
		expect(invalid.isError).toBe(true);
		expect((await store.loadOne("refinement"))?.pages[0]).toEqual(
			saved.pages[0],
		);
		expect(documents.resolve("refinement")?.pages[0]).toEqual(saved.pages[0]);
		await store.close();
	});
	it("appends a page and sets it active", async () => {
		const { store, bus, documents } = fixture();
		await store.saveDoc(makeDoc("d"));
		await documents.loadAll();
		const listener = vi.fn();
		bus.on("document:loaded", listener);

		const tool = createMaketPageTool({
			bus,
			documents,
			pageComposition: compositionFor(store, bus, documents),
		});
		const res = await tool.handler(
			{
				action: "add",
				doc: "d",
				name: "Second",
				html: `<div data-id="p2">Hi</div>`,
			},
			NO_EXTRA,
		);
		expect(res.isError).toBeUndefined();
		const d = documents.resolve("d");
		expect(d?.pages).toHaveLength(2);
		expect(d?.pages[1]?.name).toBe("Second");
		expect(d?.activePage).toBe(1);
		expect(listener).toHaveBeenCalledWith({ docName: "d" });
		await store.close();
	});

	it("refuses Mustache in a page link", async () => {
		const { store, bus, documents } = fixture();
		await store.saveDoc(makeDoc("d"));
		await documents.loadAll();
		const tool = createMaketPageTool({
			bus,
			documents,
			pageComposition: compositionFor(store, bus, documents),
		});
		const res = await tool.handler(
			{
				action: "add",
				doc: "d",
				name: "Second",
				html: '<a data-id="back" href="#page={{n}}">Back</a>',
			},
			NO_EXTRA,
		);
		expect(res.isError).toBe(true);
		expect((res.content[0] as any).text).toContain(
			'`#page={{n}}` on data-id="back"',
		);
		expect(documents.resolve("d")?.pages).toHaveLength(1);
		await store.close();
	});

	it("errors when the document is missing", async () => {
		const { store, bus, documents } = fixture();
		const tool = createMaketPageTool({
			bus,
			documents,
			pageComposition: compositionFor(store, bus, documents),
		});
		const res = await tool.handler(
			{ action: "add", doc: "ghost", name: "x", html: "<p></p>" },
			NO_EXTRA,
		);
		expect(res.isError).toBe(true);
		await store.close();
	});

	it("errors when required args are missing", async () => {
		const { store, bus, documents } = fixture();
		await store.saveDoc(makeDoc("d"));
		await documents.loadAll();
		const tool = createMaketPageTool({
			bus,
			documents,
			pageComposition: compositionFor(store, bus, documents),
		});
		const res = await tool.handler({ action: "add", doc: "d" }, NO_EXTRA);
		expect(res.isError).toBe(true);
		await store.close();
	});

	it("normalizes relative image src paths to /assets/...", async () => {
		const { store, bus, documents } = fixture();
		await store.saveDoc(makeDoc("d"));
		await documents.loadAll();
		const tool = createMaketPageTool({
			bus,
			documents,
			pageComposition: compositionFor(store, bus, documents),
		});
		await tool.handler(
			{
				action: "add",
				doc: "d",
				name: "img",
				html: `<img data-id="pic" src="logo.png">`,
			},
			NO_EXTRA,
		);
		const added = documents.resolve("d")?.pages[1];
		expect(added?.html).toMatch(/src="\/assets\/logo\.png"/);
		await store.close();
	});

	it("stores and reads a JSON Forms page as an alternative to HTML", async () => {
		const { store, bus, documents } = fixture();
		await store.saveDoc(makeDoc("d"));
		await documents.loadAll();
		const tool = createMaketPageTool({
			bus,
			documents,
			pageComposition: compositionFor(store, bus, documents),
		});

		const added = await tool.handler(
			{
				action: "add",
				doc: "d",
				name: "Form",
				json_forms: {
					uischema: {
						type: "Control",
						scope: "#/properties/title",
					},
				},
			},
			NO_EXTRA,
		);

		expect(added.isError).toBeUndefined();
		expect(documents.resolve("d")?.pages[1]).toMatchObject({
			html: undefined,
			jsonForms: {
				uischema: { type: "Control", scope: "#/properties/title" },
			},
		});
		const read = await tool.handler(
			{ action: "get_form", doc: "d", page: 2 },
			NO_EXTRA,
		);
		expect((read.content[0] as any).text).toContain('"#/properties/title"');
		expect(read.structuredContent).toEqual(
			JSON.parse((read.content[0] as any).text),
		);
		expect((await store.loadOne("d"))?.pages[1]?.jsonForms).toBeTruthy();
		await store.close();
	});

	it("answers get_form on an HTML page without a form with the way to add one", async () => {
		const { store, bus, documents } = fixture();
		const doc = makeDoc("d");
		const page = doc.pages[0];
		if (!page) throw new Error("Fixture page missing.");
		page.html = '<h1 data-id="title">Sign up</h1>';
		await store.saveDoc(doc);
		await documents.loadAll();
		const tool = createMaketPageTool({
			bus,
			documents,
			pageComposition: compositionFor(store, bus, documents),
		});

		const read = await tool.handler(
			{ action: "get_form", doc: "d", page: 1 },
			NO_EXTRA,
		);

		expect(read.isError).toBeUndefined();
		const said = (read.content[0] as { text: string }).text;
		expect(said).toContain("has no JSON Forms template yet");
		expect(said).toContain("HTML and a form combine on the same page");
		expect(said).toContain("<!--maket-json-form-->");
		expect(said).not.toContain("uses HTML, not JSON Forms");
		expect(said).toContain(
			"maket_page action=set_form doc=d page=1 json_forms=",
		);
		await store.close();
	});

	it("rejects an invalid state template and restores memory and DB", async () => {
		const { store, bus, documents } = fixture();
		const doc = makeDoc("living");
		const page = doc.pages[0];
		if (!page) throw new Error("Fixture page missing.");
		page.html = '<p data-id="title">{{ state.title }}</p>';
		await store.saveDoc(doc);
		await store.initializeDocumentState(
			doc.id,
			{
				type: "object",
				properties: { title: { type: "string" } },
				required: ["title"],
			},
			{ title: "Safe" },
		);
		await documents.loadAll();
		const tool = createMaketPageTool({
			bus,
			documents,
			pageComposition: compositionFor(store, bus, documents),
		});

		const result = await tool.handler(
			{
				action: "add",
				doc: "living",
				name: "Unsafe",
				html: '<p data-id="bad">{{ page.number }}</p>',
			},
			NO_EXTRA,
		);

		expect(result.isError).toBe(true);
		expect(documents.resolve("living")?.pages).toHaveLength(1);
		expect((await store.loadOne("living"))?.pages).toHaveLength(1);
		await store.close();
	});

	it("marks pages added to an instantiated document as instance-owned", async () => {
		const { store, bus, documents } = fixture();
		const doc = makeDoc("instance");
		doc.meta.structuredWorkspace = {
			role: "item",
			workspaceId: "workspace-1",
			collectionId: "backlog",
			itemId: "item-1",
			bindingId: "task",
		};
		await store.saveDoc(doc);
		await documents.loadAll();
		const tool = createMaketPageTool({
			bus,
			documents,
			pageComposition: compositionFor(store, bus, documents),
		});

		const result = await tool.handler(
			{
				action: "add",
				doc: "instance",
				name: "Notes",
				html: "<p>Notes</p>",
			},
			NO_EXTRA,
		);

		expect(result.isError).toBeUndefined();
		expect(documents.resolve("instance")?.pages[1]?.provenance).toEqual({
			kind: "instance",
			workspaceId: "workspace-1",
		});
		await store.close();
	});
});

describe("maket_page — action=remove", () => {
	it("refuses to remove the last page", async () => {
		const { store, bus, documents } = fixture();
		await store.saveDoc(makeDoc("d", 1));
		await documents.loadAll();
		const tool = createMaketPageTool({
			bus,
			documents,
			pageComposition: compositionFor(store, bus, documents),
		});
		const res = await tool.handler(
			{ action: "remove", doc: "d", page: 1 },
			NO_EXTRA,
		);
		expect(res.isError).toBe(true);
		await store.close();
	});

	it("removes a page by 1-based index and clamps activePage", async () => {
		const { store, bus, documents } = fixture();
		const d = makeDoc("d", 3);
		d.activePage = 2;
		await store.saveDoc(d);
		await documents.loadAll();

		const tool = createMaketPageTool({
			bus,
			documents,
			pageComposition: compositionFor(store, bus, documents),
		});
		const res = await tool.handler(
			{ action: "remove", doc: "d", page: 3 },
			NO_EXTRA,
		);
		expect(res.isError).toBeUndefined();
		const doc = documents.resolve("d");
		expect(doc?.pages).toHaveLength(2);
		expect(doc?.activePage).toBe(1);
		await store.close();
	});

	it("errors for an out-of-range page", async () => {
		const { store, bus, documents } = fixture();
		await store.saveDoc(makeDoc("d", 2));
		await documents.loadAll();
		const tool = createMaketPageTool({
			bus,
			documents,
			pageComposition: compositionFor(store, bus, documents),
		});
		const res = await tool.handler(
			{ action: "remove", doc: "d", page: 99 },
			NO_EXTRA,
		);
		expect(res.isError).toBe(true);
		await store.close();
	});
});

describe("maket_page — Structured Workspace template protection", () => {
	it("refuses to remove or move a template-controlled page", async () => {
		const { store, bus, documents } = fixture();
		const doc = makeDoc("instance", 2);
		const templatePage = doc.pages[0];
		const instancePage = doc.pages[1];
		if (!templatePage || !instancePage) throw new Error("Fixture incomplete.");
		templatePage.provenance = {
			kind: "template",
			workspaceId: "workspace-1",
			templateDocumentId: "template-1",
			templatePageId: "template-page-1",
		};
		instancePage.provenance = {
			kind: "instance",
			workspaceId: "workspace-1",
		};
		await store.saveDoc(doc);
		await documents.loadAll();
		const tool = createMaketPageTool({
			bus,
			documents,
			pageComposition: compositionFor(store, bus, documents),
		});

		const removed = await tool.handler(
			{ action: "remove", doc: "instance", page: 1 },
			NO_EXTRA,
		);
		expect(removed.isError).toBe(true);
		expect(documents.resolve("instance")?.pages).toHaveLength(2);

		const moved = await tool.handler(
			{ action: "reorder", doc: "instance", from: 1, to: 2 },
			NO_EXTRA,
		);
		expect(moved.isError).toBe(true);
		expect(documents.resolve("instance")?.pages[0]?.name).toBe("P1");
		await store.close();
	});

	it("keeps instance-owned pages after all template-controlled pages", async () => {
		const { store, bus, documents } = fixture();
		const doc = makeDoc("instance", 3);
		for (const [index, page] of doc.pages.entries()) {
			page.provenance =
				index < 2
					? {
							kind: "template",
							workspaceId: "workspace-1",
							templateDocumentId: "template-1",
							templatePageId: `template-page-${index + 1}`,
						}
					: { kind: "instance", workspaceId: "workspace-1" };
		}
		await store.saveDoc(doc);
		await documents.loadAll();
		const tool = createMaketPageTool({
			bus,
			documents,
			pageComposition: compositionFor(store, bus, documents),
		});

		const result = await tool.handler(
			{ action: "reorder", doc: "instance", from: 3, to: 1 },
			NO_EXTRA,
		);
		expect(result.isError).toBe(true);
		expect(
			documents.resolve("instance")?.pages.map((page) => page.name),
		).toEqual(["P1", "P2", "P3"]);
		await store.close();
	});
});

describe("maket_page — action=rename", () => {
	it("renames by 1-based index", async () => {
		const { store, bus, documents } = fixture();
		await store.saveDoc(makeDoc("d", 2));
		await documents.loadAll();
		const tool = createMaketPageTool({
			bus,
			documents,
			pageComposition: compositionFor(store, bus, documents),
		});
		const res = await tool.handler(
			{ action: "rename", doc: "d", page: 2, name: "Cover" },
			NO_EXTRA,
		);
		expect(res.isError).toBeUndefined();
		expect(documents.resolve("d")?.pages[1]?.name).toBe("Cover");
		await store.close();
	});

	it("errors when the document is missing", async () => {
		const { store, bus, documents } = fixture();
		const tool = createMaketPageTool({
			bus,
			documents,
			pageComposition: compositionFor(store, bus, documents),
		});
		const res = await tool.handler(
			{ action: "rename", doc: "ghost", page: 1, name: "x" },
			NO_EXTRA,
		);
		expect(res.isError).toBe(true);
		await store.close();
	});
});

describe("maket_page — action=reorder", () => {
	it("moves a page and adjusts activePage when the moved page was active", async () => {
		const { store, bus, documents } = fixture();
		const d = makeDoc("d", 3);
		d.activePage = 0;
		await store.saveDoc(d);
		await documents.loadAll();

		const tool = createMaketPageTool({
			bus,
			documents,
			pageComposition: compositionFor(store, bus, documents),
		});
		const res = await tool.handler(
			{ action: "reorder", doc: "d", from: 1, to: 3 },
			NO_EXTRA,
		);
		expect(res.isError).toBeUndefined();
		const doc = documents.resolve("d");
		expect(doc?.pages[2]?.name).toBe("P1");
		expect(doc?.activePage).toBe(2);
		await store.close();
	});

	it("errors when from is out of range", async () => {
		const { store, bus, documents } = fixture();
		await store.saveDoc(makeDoc("d", 2));
		await documents.loadAll();
		const tool = createMaketPageTool({
			bus,
			documents,
			pageComposition: compositionFor(store, bus, documents),
		});
		const res = await tool.handler(
			{ action: "reorder", doc: "d", from: 99, to: 1 },
			NO_EXTRA,
		);
		expect(res.isError).toBe(true);
		await store.close();
	});
});

describe("maket_page — action=list", () => {
	it("returns a numbered summary with a marker on the active page", async () => {
		const { store, bus, documents } = fixture();
		const d = makeDoc("d", 3);
		d.activePage = 1;
		await store.saveDoc(d);
		await documents.loadAll();

		const tool = createMaketPageTool({
			bus,
			documents,
			pageComposition: compositionFor(store, bus, documents),
		});
		const res = await tool.handler({ action: "list", doc: "d" }, NO_EXTRA);
		const text = (res.content[0] as any).text as string;
		expect(text).toMatch(/3 pages:/);
		expect(text).toMatch(/2\. P2 \(HTML, 0 elements\) ●/);
		await store.close();
	});

	it("errors when the document is missing", async () => {
		const { store, bus, documents } = fixture();
		const tool = createMaketPageTool({
			bus,
			documents,
			pageComposition: compositionFor(store, bus, documents),
		});
		const res = await tool.handler({ action: "list", doc: "ghost" }, NO_EXTRA);
		expect(res.isError).toBe(true);
		await store.close();
	});
});
