import type { DocMeta, Store } from "@maket/store";
import { expect } from "vitest";
import { makeDoc } from "../fixtures.js";
import type { ContractCase } from "../subject.js";

const marker = '<p data-id="reference-marker">reference-marker-html</p>';

function owned(owner: NonNullable<DocMeta["structuredWorkspace"]>): DocMeta {
	return { structuredWorkspace: owner };
}

const item = (workspaceId: string, itemId: string) =>
	owned({
		role: "item",
		workspaceId,
		collectionId: "items",
		itemId,
		bindingId: "item",
	});

async function saveWorkspaceDocuments(store: Store): Promise<void> {
	await store.saveDocs([
		makeDoc("template", {
			id: "doc-template",
			meta: {
				...owned({
					role: "template",
					workspaceId: "ws",
					templateRoles: [{ role: "detail", collectionId: "items" }],
					previousCategory: "Templates",
				}),
				structuredWorkspaceGenerated: true,
			},
		}),
		makeDoc("index", {
			id: "doc-index",
			meta: {
				...owned({
					role: "collection",
					workspaceId: "ws",
					collectionId: "items",
				}),
				locked: true,
			},
		}),
		makeDoc("other index", {
			meta: owned({
				role: "collection",
				workspaceId: "ws",
				collectionId: "others",
			}),
		}),
		makeDoc("row", { meta: item("ws", "one") }),
		makeDoc("elsewhere", { meta: item("ws-2", "one") }),
		makeDoc("plain"),
	]);
}

const names = (entries: ReadonlyArray<{ name: string }>) =>
	entries.map((entry) => entry.name);

/** `wanted` in the order of the stored documents: last save, then name. */
async function inStoredOrder(
	store: Store,
	wanted: string[],
): Promise<string[]> {
	const kept = new Set(wanted);
	return (await store.listDocumentNames()).filter((name) => kept.has(name));
}

export const documentReferenceCases: ContractCase[] = [
	{
		name: "lists the documents of a charte, item documents included, without the content of their pages",
		covers: ["listDocumentsByCharte"],
		async run({ store }) {
			await store.saveDocs([
				makeDoc("first", {
					id: "doc-first",
					category: "reports",
					dataModel: "state",
					meta: { charte: "brand", locked: true },
					pages: [{ id: "p", elements: [{ id: "x" }], html: marker }],
				}),
				makeDoc("other", { meta: { charte: "other" } }),
				makeDoc("row", { meta: { ...item("ws", "one"), charte: "brand" } }),
			]);
			const found = await store.listDocumentsByCharte("brand");
			expect(JSON.stringify(found)).not.toContain("reference-marker");
			expect(names(found)).toEqual(["first", "row"]);
			expect(found[0]).toEqual({
				id: "doc-first",
				name: "first",
				category: "reports",
				dataModel: "state",
				locked: true,
				owner: null,
				generated: false,
				inline: false,
			});
			expect(await store.listDocumentsByCharte("absent")).toEqual([]);
		},
	},
	{
		name: "lists the documents a Structured Workspace owns, by role and by collection",
		covers: ["listStructuredWorkspaceDocuments"],
		async run({ store }) {
			await saveWorkspaceDocuments(store);
			expect(names(await store.listStructuredWorkspaceDocuments("ws"))).toEqual(
				await inStoredOrder(store, ["template", "index", "other index", "row"]),
			);
			const indexes = await store.listStructuredWorkspaceDocuments("ws", {
				role: "collection",
				collectionId: "items",
			});
			expect(indexes).toEqual([
				{
					id: "doc-index",
					name: "index",
					category: "general",
					dataModel: "static",
					locked: true,
					owner: {
						role: "collection",
						workspaceId: "ws",
						collectionId: "items",
					},
					generated: false,
					inline: false,
				},
			]);
			const [template] = await store.listStructuredWorkspaceDocuments("ws", {
				role: "template",
			});
			expect(template).toMatchObject({
				name: "template",
				generated: true,
				owner: {
					role: "template",
					templateRoles: [{ role: "detail", collectionId: "items" }],
					previousCategory: "Templates",
				},
			});
			expect(await store.listStructuredWorkspaceDocuments("absent")).toEqual(
				[],
			);
		},
	},
	{
		name: "loads document references by identifier or by name",
		covers: ["loadDocumentReferences"],
		async run({ store }) {
			await saveWorkspaceDocuments(store);
			const found = await store.loadDocumentReferences({
				ids: ["doc-template", "unknown"],
				names: ["plain", "index"],
			});
			expect(names(found)).toEqual(
				await inStoredOrder(store, ["template", "index", "plain"]),
			);
			expect(found.find((entry) => entry.name === "template")?.generated).toBe(
				true,
			);
			expect(await store.loadDocumentReferences({})).toEqual([]);
		},
	},
	{
		name: "lists the pages bound to a collection without their content",
		covers: ["listPageCollectionBindings"],
		async run({ store }) {
			await store.saveDocs([
				makeDoc("bound", {
					id: "doc-bound",
					pages: [
						{ id: "p0", elements: [], html: marker },
						{
							id: "p1",
							elements: [],
							html: marker,
							collection: { name: "clients" },
						},
						{
							id: "p2",
							elements: [],
							html: marker,
							collection: { name: "agents" },
						},
					],
				}),
				makeDoc("free"),
			]);
			const all = await store.listPageCollectionBindings();
			expect(JSON.stringify(all)).not.toContain("reference-marker");
			expect(all).toEqual([
				{
					documentId: "doc-bound",
					documentName: "bound",
					pageIndex: 1,
					pageId: "p1",
					collection: "clients",
				},
				{
					documentId: "doc-bound",
					documentName: "bound",
					pageIndex: 2,
					pageId: "p2",
					collection: "agents",
				},
			]);
			expect(
				await store.listPageCollectionBindings({ collection: "agents" }),
			).toEqual([all[1]]);
			expect(
				await store.listPageCollectionBindings({ collection: "absent" }),
			).toEqual([]);
		},
	},
	{
		name: "locates a page by the identifiers of its document and of the page",
		covers: ["locatePage"],
		async run({ store }) {
			await store.saveDoc(
				makeDoc("located", {
					id: "doc-located",
					pages: [
						{ id: "p0", elements: [], html: marker },
						{ id: "p1", elements: [], collection: { name: "clients" } },
					],
				}),
			);
			expect(await store.locatePage("doc-located", "p0")).toEqual({
				documentName: "located",
				pageIndex: 0,
				collection: null,
			});
			expect(await store.locatePage("doc-located", "p1")).toEqual({
				documentName: "located",
				pageIndex: 1,
				collection: "clients",
			});
			expect(await store.locatePage("doc-located", "absent")).toBeNull();
			expect(await store.locatePage("absent", "p0")).toBeNull();
		},
	},
	{
		name: "counts the documents, item documents included unless told",
		covers: ["countDocuments"],
		async run({ store }) {
			expect(await store.countDocuments()).toBe(0);
			await saveWorkspaceDocuments(store);
			expect(await store.countDocuments()).toBe(6);
			expect(await store.countDocuments({ withoutItemDocuments: true })).toBe(
				4,
			);
		},
	},
	{
		name: "lists the document names by last save, then name",
		covers: ["listDocumentNames"],
		async run({ store }) {
			await saveWorkspaceDocuments(store);
			await store.saveDoc(makeDoc("plain"));
			const all = await store.listDocumentNames();
			expect(all.at(-1)).toBe("plain");
			expect(all.toSorted()).toEqual(
				[
					"elsewhere",
					"index",
					"other index",
					"plain",
					"row",
					"template",
				].toSorted(),
			);
			expect(
				await store.listDocumentNames({ withoutItemDocuments: true }),
			).toEqual(all.filter((name) => name !== "row" && name !== "elsewhere"));
		},
	},
	{
		name: "reads the most recent pin timestamp",
		covers: ["latestPinnedAt"],
		async run({ store }) {
			expect(await store.latestPinnedAt()).toBeNull();
			await store.saveDocs([
				makeDoc("early", { pinnedAt: "2026-11-16T09:00:00.000Z" }),
				makeDoc("late", { pinnedAt: "2026-11-17T09:00:00.000Z" }),
				makeDoc("unpinned"),
			]);
			expect(await store.latestPinnedAt()).toBe("2026-11-17T09:00:00.000Z");
		},
	},
	{
		name: "lists the documents of a category and of its subcategories",
		covers: ["listDocumentsInCategory"],
		async run({ store }) {
			await store.saveDocs([
				makeDoc("top", { category: "reports" }),
				makeDoc("nested", { category: "reports/2026", meta: { locked: true } }),
				makeDoc("sibling", { category: "reports-old" }),
				makeDoc("row", { category: "reports", meta: item("ws", "one") }),
				makeDoc("other", { category: "general" }),
			]);
			const found = await store.listDocumentsInCategory("reports");
			expect(names(found)).toEqual(
				await inStoredOrder(store, ["top", "nested", "row"]),
			);
			const byName = new Map(found.map((entry) => [entry.name, entry]));
			expect(byName.get("nested")?.locked).toBe(true);
			expect(byName.get("row")?.owner?.role).toBe("item");
			expect(await store.listDocumentsInCategory("absent")).toEqual([]);
		},
	},
	{
		name: "writes document categories without rewriting pages and moves them to the end of the summaries",
		covers: ["setDocumentCategories"],
		async run({ store }) {
			await store.saveDocs([
				makeDoc("first", {
					category: "reports",
					pages: [{ id: "p", elements: [{ id: "kept" }], html: marker }],
				}),
				makeDoc("second", { category: "reports/2026" }),
				makeDoc("still"),
			]);
			const before = await store.listTimestamps();
			await store.setDocumentCategories([
				{ name: "first", category: "archive" },
				{ name: "second", category: "archive/2026" },
			]);
			const after = await store.listTimestamps();
			for (const name of ["first", "second"])
				expect(String(after.get(name)) > String(before.get(name))).toBe(true);
			expect(after.get("still")).toBe(before.get("still"));
			expect(
				(await store.listDocumentSummaries()).map((entry) => entry.name),
			).toEqual(["still", "first", "second"]);
			const first = await store.loadOne("first");
			expect(first?.category).toBe("archive");
			expect(first?.pages[0]?.html).toBe(marker);
			expect(first?.pages[0]?.elements).toEqual([{ id: "kept" }]);
			expect((await store.loadOne("second"))?.category).toBe("archive/2026");
		},
	},
];
