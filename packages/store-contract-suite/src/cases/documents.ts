import { createDocument } from "@maket/store";
import { expect } from "vitest";
import { makeDoc, millisecondsFormat } from "../fixtures.js";
import type { ContractCase } from "../subject.js";

export const documentCases: ContractCase[] = [
	{
		name: "a new store is empty and closes",
		covers: ["isEmpty", "close"],
		async run({ store }) {
			expect(await store.isEmpty()).toBe(true);
		},
	},
	{
		name: "round-trips a document (save → loadOne)",
		covers: ["saveDoc", "loadOne"],
		async run({ store }) {
			await store.saveDoc(makeDoc("poster"));
			const loaded = await store.loadOne("poster");
			expect(loaded?.name).toBe("poster");
			expect(loaded?.canvas.format).toBe("A4");
			expect(await store.loadOne("absent")).toBeNull();
		},
	},
	{
		name: "keeps the JSON of a document as written, key order included",
		covers: ["saveDoc", "loadOne"],
		async run({ store }) {
			const doc = makeDoc("ordered", {
				meta: { teamNotes: "z", designNotes: "a", rating: 1.5, locked: false },
				pages: [
					{
						id: "p",
						name: "P",
						elements: [{ z: 1, a: [true, null, "é"] }],
						canvas: { w: 100.25, format: "A5" },
						jsonForms: { schema: { type: "object" }, uischema: {} } as never,
					},
				],
			});
			await store.saveDoc(doc);
			const loaded = await store.loadOne("ordered");
			expect(JSON.stringify(loaded?.meta)).toBe(JSON.stringify(doc.meta));
			const [saved, page] = [doc.pages[0], loaded?.pages[0]];
			for (const field of ["elements", "canvas", "jsonForms"] as const)
				expect(JSON.stringify(page?.[field])).toBe(
					JSON.stringify(saved?.[field]),
				);
		},
	},
	{
		name: "advances the document render timestamp across back-to-back saves",
		covers: ["saveDoc", "listTimestamps"],
		async run({ store }) {
			const doc = makeDoc("rapid-updates");
			await store.saveDoc(doc);
			const first = (await store.listTimestamps()).get(doc.name);
			doc.canvas = { ...doc.canvas, format: "A3", w: 420 };
			await store.saveDoc(doc);
			const second = (await store.listTimestamps()).get(doc.name);
			expect(first).toMatch(millisecondsFormat);
			expect(second).toMatch(millisecondsFormat);
			expect(second && first && second > first).toBe(true);
		},
	},
	{
		name: "preserves page ids across save and load",
		covers: ["saveDoc", "loadOne"],
		async run({ store }) {
			const doc = createDocument({
				...makeDoc("pages"),
				pages: [
					{ id: "page-a", name: "A", elements: [], html: "<p>A</p>" },
					{ id: "page-b", name: "B", elements: [], html: "<p>B</p>" },
				],
			});
			await store.saveDoc(doc);
			const loaded = await store.loadOne("pages");
			expect(loaded?.pages.map((page) => page.id)).toEqual([
				"page-a",
				"page-b",
			]);
			expect(loaded?.pages[1]?.html).toBe("<p>B</p>");
		},
	},
	{
		name: "preserves page collection references across save and load",
		covers: ["saveDoc", "loadOne"],
		async run({ store }) {
			const doc = createDocument({
				...makeDoc("bound"),
				pages: [
					{
						id: "page-a",
						name: "A",
						elements: [],
						html: "<p>{{ client_name }}</p>",
						collection: { name: "clients" },
					},
				],
			});
			await store.saveDoc(doc);
			const loaded = await store.loadOne("bound");
			expect(loaded?.pages[0]?.collection).toEqual({ name: "clients" });
		},
	},
	{
		name: "rolls back every document of a failed bulk save",
		covers: ["saveDocs"],
		async run({ store }) {
			const circular: Record<string, unknown> = {};
			circular.self = circular;
			await expect(
				store.saveDocs([
					makeDoc("first"),
					makeDoc("broken", { meta: circular as never }),
				]),
			).rejects.toThrow();
			expect(await store.loadOne("first")).toBeNull();
		},
	},
	{
		name: "loadById resolves by document UUID",
		covers: ["loadById"],
		async run({ store }) {
			const doc = makeDoc("byId");
			await store.saveDoc(doc);
			expect((await store.loadById(doc.id))?.name).toBe("byId");
			expect(await store.loadById("absent")).toBeNull();
		},
	},
	{
		name: "renames a document with its pages and advances its timestamp",
		covers: ["renameDoc"],
		async run({ store }) {
			const doc = createDocument({
				...makeDoc("old"),
				pages: [{ id: "p1", name: "One", elements: [] }],
			});
			await store.saveDoc(doc);
			const before = (await store.listTimestamps()).get("old");
			await store.renameDoc("old", "new");
			expect(await store.loadOne("old")).toBeNull();
			const renamed = await store.loadOne("new");
			expect(renamed?.id).toBe(doc.id);
			expect(renamed?.pages.map((page) => page.id)).toEqual(["p1"]);
			const after = (await store.listTimestamps()).get("new");
			expect(after && before && after > before).toBe(true);
		},
	},
	{
		name: "pins a document without advancing its timestamp",
		covers: ["setDocumentPin"],
		async run({ store }) {
			await store.saveDoc(makeDoc("pinned"));
			const before = (await store.listTimestamps()).get("pinned");
			await store.setDocumentPin("pinned", "2026-11-15T10:00:00.000Z");
			expect((await store.loadOne("pinned"))?.pinnedAt).toBe(
				"2026-11-15T10:00:00.000Z",
			);
			expect((await store.listTimestamps()).get("pinned")).toBe(before);
			await store.setDocumentPin("pinned", null);
			expect((await store.loadOne("pinned"))?.pinnedAt).toBeNull();
		},
	},
	{
		name: "sets the active page without moving the document in the list",
		covers: ["setDocumentActivePage"],
		async run({ store }) {
			await store.saveDoc(
				makeDoc("focused", {
					pages: [
						{ id: "one", name: "One", elements: [], html: "<p>1</p>" },
						{ id: "two", name: "Two", elements: [], html: "<p>2</p>" },
					],
				}),
			);
			await store.saveDoc(makeDoc("later"));
			const before = (await store.listTimestamps()).get("focused");
			await store.setDocumentActivePage("focused", 1);
			expect((await store.loadOne("focused"))?.activePage).toBe(1);
			expect((await store.listTimestamps()).get("focused")).toBe(before);
			expect(
				(await store.listDocumentSummaries()).map((entry) => entry.name),
			).toEqual(["focused", "later"]);
		},
	},
	{
		name: "deleteDoc removes a document and isEmpty follows",
		covers: ["deleteDoc", "isEmpty"],
		async run({ store }) {
			await store.saveDoc(makeDoc("gone"));
			expect(await store.isEmpty()).toBe(false);
			await store.deleteDoc("gone");
			expect(await store.loadOne("gone")).toBeNull();
			expect(await store.isEmpty()).toBe(true);
		},
	},
	{
		name: "lists the summary of a document without the content of its pages",
		covers: ["listDocumentSummaries"],
		async run({ store }) {
			const html = '<p data-id="summary-marker">summary-marker-html</p>';
			await store.saveDoc(
				makeDoc("summarized", {
					id: "doc-summarized",
					category: "reports/2026",
					dataModel: "collection",
					canvas: {
						format: "A5",
						orientation: "landscape",
						w: 210,
						h: 148,
						bg: "#fff",
					},
					meta: {
						rating: 4,
						charte: "brand",
						locked: true,
						emailDraftUrl: "https://mail.example/draft",
						emailDraftRole: "attachment",
						designNotes: "summary-marker-notes",
					},
					pinnedAt: "2026-11-16T09:00:00.000Z",
					pages: [
						{
							id: "p1",
							elements: [{ id: "summary-marker-element" }],
							html,
							collection: { name: "clients" },
						},
						{ id: "p2", elements: [], html, collection: { name: "agents" } },
						{ id: "p3", elements: [], html, collection: { name: "clients" } },
						{ id: "p4", elements: [], html },
					],
				}),
			);
			await store.saveDoc(makeDoc("blank", { pages: [] }));
			const timestamps = await store.listTimestamps();
			const summaries = await store.listDocumentSummaries();
			expect(JSON.stringify(summaries)).not.toContain("summary-marker");
			expect(summaries.find((entry) => entry.name === "summarized")).toEqual({
				id: "doc-summarized",
				name: "summarized",
				category: "reports/2026",
				dataModel: "collection",
				format: "A5",
				orientation: "landscape",
				rating: 4,
				charte: "brand",
				locked: true,
				emailDraftUrl: "https://mail.example/draft",
				emailDraftRole: "attachment",
				pinnedAt: "2026-11-16T09:00:00.000Z",
				updatedAt: timestamps.get("summarized"),
				pageCount: 4,
				collectionBindings: [
					{ name: "agents", pageCount: 1 },
					{ name: "clients", pageCount: 2 },
				],
			});
			expect(summaries.find((entry) => entry.name === "blank")).toMatchObject({
				category: "general",
				dataModel: "static",
				locked: false,
				pinnedAt: null,
				pageCount: 1,
				collectionBindings: [],
			});
			expect((await store.loadOne("blank"))?.pages).toHaveLength(1);
		},
	},
	{
		name: "lists document summaries by last save, then name",
		covers: ["listDocumentSummaries", "saveDocs"],
		async run({ store }) {
			const [first, second, third] = [
				makeDoc("c-first"),
				makeDoc("b-second"),
				makeDoc("a-third"),
			];
			await store.saveDocs([first, second, third]);
			await store.saveDoc(second);
			const names = (await store.listDocumentSummaries()).map(
				(entry) => entry.name,
			);
			expect(names).toEqual(await store.listDocumentNames());
			expect(names.toSorted()).toEqual(["a-third", "b-second", "c-first"]);
			expect(names.at(-1)).toBe("b-second");
		},
	},
	{
		name: "lists Structured Workspace documents only when asked, never item documents",
		covers: ["listDocumentSummaries"],
		async run({ store }) {
			await store.saveDocs([
				makeDoc("plain"),
				makeDoc("template", {
					meta: {
						structuredWorkspace: {
							role: "template",
							workspaceId: "ws",
							templateRoles: [],
						},
					},
				}),
				makeDoc("index", {
					meta: {
						structuredWorkspace: {
							role: "collection",
							workspaceId: "ws",
							collectionId: "items",
						},
					},
				}),
				makeDoc("item", {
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
			]);
			const names = async (withStructuredWorkspaceDocuments?: boolean) =>
				(
					await store.listDocumentSummaries({
						withStructuredWorkspaceDocuments,
					})
				)
					.map((entry) => entry.name)
					.toSorted();
			expect(await names()).toEqual(["plain"]);
			expect(await names(true)).toEqual(["index", "plain", "template"]);
		},
	},
];
