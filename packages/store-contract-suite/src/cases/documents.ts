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
		name: "loadAll returns every saved document, without item documents on demand",
		covers: ["saveDocs", "loadAll"],
		async run({ store }) {
			await store.saveDocs([
				makeDoc("a"),
				makeDoc("b"),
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
			const all = await store.loadAll();
			expect(all.map((doc) => doc.name).sort()).toEqual(["a", "b", "item"]);
			const withoutItems = await store.loadAll({ withoutItemDocuments: true });
			expect(withoutItems.map((doc) => doc.name).sort()).toEqual(["a", "b"]);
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
];
