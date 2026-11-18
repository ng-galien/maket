import { createDocument, type Document, type Store } from "@maket/store";
import { createSQLiteStore } from "@maket/store-sqlite";
import { describe, expect, it, vi } from "vitest";
import { createDocuments, type Documents } from "./documents.js";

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

describe("documents service", () => {
	it("loadAll hydrates the in-memory registry from the store", async () => {
		const store = createSQLiteStore(":memory:");
		await store.saveDoc(makeDoc("a"));
		await store.saveDoc(makeDoc("b"));

		const docs = createDocuments({ store });
		await docs.loadAll();

		expect(docs.resolve("a")?.name).toBe("a");
		expect(docs.resolve("b")?.name).toBe("b");
		await store.close();
	});

	it("resolve returns null for an unknown document", async () => {
		const store = createSQLiteStore(":memory:");
		const docs = createDocuments({ store });
		expect(docs.resolve("missing")).toBeNull();
		await store.close();
	});

	it("resolveOrLoad falls back to the store and caches the hit", async () => {
		const store = createSQLiteStore(":memory:");
		await store.saveDoc(makeDoc("persisted"));

		const docs = createDocuments({ store });
		expect(docs.resolve("persisted")).toBeNull();

		const first = await docs.resolveOrLoad("persisted");
		expect(first?.name).toBe("persisted");
		expect(docs.resolve("persisted")).toBe(first);

		// Second call returns cached instance (same reference)
		expect(await docs.resolveOrLoad("persisted")).toBe(first);
		await store.close();
	});

	it("create writes a new document to the store, then holds it", async () => {
		const store = createSQLiteStore(":memory:");
		const docs = createDocuments({ store });
		const d = makeDoc("draft");

		await docs.create(d);

		expect((await store.loadOne("draft"))?.name).toBe("draft");
		expect(docs.resolve("draft")).toBe(d);
		await expect(docs.create(makeDoc("draft"))).rejects.toThrow(
			'Document "draft" already exists',
		);
		await store.close();
	});

	it("change ends missing on an unknown document and writes nothing", async () => {
		const store = createSQLiteStore(":memory:");
		const docs = createDocuments({ store });
		const mutate = vi.fn();
		expect(await docs.change("ghost", mutate)).toEqual({
			ok: false,
			missing: true,
		});
		expect(mutate).not.toHaveBeenCalled();
		expect(await store.isEmpty()).toBe(true);
		await store.close();
	});

	it("rejects an invalid state template and restores the cached document", async () => {
		const store = createSQLiteStore(":memory:");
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
		const docs = createDocuments({ store });
		await docs.loadAll();
		const cached = docs.resolve("living");
		if (!cached?.pages[0]) throw new Error("Fixture page missing.");
		await expect(
			docs.change("living", (document) => {
				const first = document.pages[0];
				if (first) first.html = '<p data-id="bad">{{ page.number }}</p>';
			}),
		).rejects.toThrow(/state namespace/);
		expect(docs.resolve("living")?.pages[0]?.html).toContain("state.title");
		expect((await store.loadOne("living"))?.pages[0]?.html).toContain(
			"state.title",
		);
		await store.close();
	});

	it("delete removes from both the store and memory", async () => {
		const store = createSQLiteStore(":memory:");
		const d = makeDoc("to-delete");
		await store.saveDoc(d);

		const docs = createDocuments({ store });
		await docs.loadAll();

		await docs.delete("to-delete");

		expect(docs.resolve("to-delete")).toBeNull();
		expect(await store.loadOne("to-delete")).toBeNull();
		await store.close();
	});

	it("protects Structured Workspace documents from generic deletion", async () => {
		const store = createSQLiteStore(":memory:");
		const document = makeDoc("instance");
		document.meta.structuredWorkspace = {
			role: "item",
			workspaceId: "workspace-1",
			collectionId: "backlog",
			itemId: "item-1",
			bindingId: "task",
		};
		await store.saveDoc(document);
		const docs = createDocuments({ store });
		await docs.loadAll();

		expect(await docs.delete("instance")).toBe(false);
		expect(await docs.resolveOrLoad("instance")).not.toBeNull();
		expect(
			await docs.delete("instance", { allowStructuredWorkspace: true }),
		).toBe(true);
		expect(docs.resolve("instance")).toBeNull();
		await store.close();
	});

	it("omits every Workspace-owned resource from the Documents library", async () => {
		const store = createSQLiteStore(":memory:");
		const a = makeDoc("a", "poster");
		const firstPage = a.pages[0];
		if (!firstPage) throw new Error("Fixture page missing.");
		firstPage.collection = { name: "clients" };
		a.pages.push(
			{
				...firstPage,
				id: "a-page-2",
				name: "Clients 2",
				collection: { name: "clients" },
			},
			{
				...firstPage,
				id: "a-page-3",
				name: "Offers",
				collection: { name: "offers" },
			},
		);
		const b = makeDoc("b", "flyer");
		a.meta.structuredWorkspace = {
			role: "template",
			workspaceId: "workspace-1",
			templateRoles: [
				{ role: "collection", collectionId: "backlog" },
				{ role: "detail", collectionId: "backlog", bindingId: "task" },
			],
		};
		b.meta.structuredWorkspace = {
			role: "item",
			workspaceId: "workspace-1",
			collectionId: "backlog",
			itemId: "item-1",
			bindingId: "task",
		};
		await store.saveDocs([a, b]);
		await store.createStructuredWorkspace({
			id: "workspace-1",
			name: "Delivery",
			dataSchema: { type: "object" },
			representationSchema: {
				version: 1,
				collections: {
					backlog: {
						name: "Backlog",
						collectionTemplateDocumentId: a.id,
						bindings: {
							task: {
								schemaPath: "/properties/task",
								detailTemplateDocumentId: a.id,
							},
						},
					},
				},
			},
		});

		const docs = createDocuments({ store });
		await docs.loadAll();

		const names = (await docs.list()).map((s) => s.name).sort();
		expect(names).toEqual([]);
		await store.close();
	});

	it("keeps item documents out of the boot load and the library listing, and loads them by id and name on demand", async () => {
		const store = createSQLiteStore(":memory:");
		const item = makeDoc("Item one", "Structured Workspaces/W");
		item.meta.structuredWorkspace = {
			role: "item",
			workspaceId: "w",
			collectionId: "items",
			itemId: "one",
			bindingId: "item",
		};
		const index = makeDoc("W — Items", "Structured Workspaces/W");
		index.meta.structuredWorkspace = {
			role: "collection",
			workspaceId: "w",
			collectionId: "items",
		};
		await store.saveDocs([item, index, makeDoc("Plain")]);
		const docs = createDocuments({ store });
		await docs.loadAll();

		expect((await docs.list()).map((summary) => summary.name)).toEqual([
			"Plain",
		]);
		expect(docs.resolve("Item one")).toBeNull();
		const workspaceListing = async () =>
			(await docs.list({ includeWorkspaceDocuments: true }))
				.map((summary) => summary.name)
				.sort();
		expect(await workspaceListing()).toEqual(["Plain", "W — Items"]);
		expect((await docs.resolveById(item.id))?.name).toBe("Item one");
		expect((await docs.resolveOrLoad("Item one"))?.id).toBe(item.id);
		expect(docs.resolve("Item one")?.id).toBe(item.id);
		expect(await workspaceListing()).toEqual([
			"Item one",
			"Plain",
			"W — Items",
		]);
		expect((await docs.list()).map((summary) => summary.name)).toEqual([
			"Plain",
		]);
		await store.close();
	});

	it("keeps cached categories when an atomic category move fails", async () => {
		const store = createSQLiteStore(":memory:");
		await store.saveDocs([
			makeDoc("root", "Products/Heroes"),
			makeDoc("child", "Products/Heroes/Portraits"),
		]);
		const docs = createDocuments({ store });
		await docs.loadAll();
		vi.spyOn(store, "setDocumentCategories").mockImplementationOnce(() => {
			throw new Error("transaction failed");
		});

		await expect(
			docs.moveCategory("Products/Heroes", "Campaigns/Heroes"),
		).rejects.toThrow("transaction failed");

		expect(docs.resolve("root")?.category).toBe("Products/Heroes");
		expect(docs.resolve("child")?.category).toBe("Products/Heroes/Portraits");
		expect((await store.loadOne("root"))?.category).toBe("Products/Heroes");
		await store.close();
	});

	describe("document list", () => {
		/** The list as the service built it by walking every full document. */
		async function listFromFullDocuments(
			store: Store,
			documents: Document[],
		): Promise<Record<string, unknown>[]> {
			const timestamps = await store.listTimestamps();
			const list: Record<string, unknown>[] = [];
			for (const document of documents) {
				const pageCounts = new Map<string, number>();
				for (const page of document.pages) {
					const name = page.collection?.name;
					if (name) pageCounts.set(name, (pageCounts.get(name) ?? 0) + 1);
				}
				const colors = document.meta?.charte
					? (await store.loadCharte(document.meta.charte))?.tokens?.color
					: undefined;
				list.push({
					id: document.id,
					name: document.name,
					category: document.category || "general",
					dataModel: document.dataModel,
					format: document.canvas?.format,
					orientation: document.canvas?.orientation || "portrait",
					rating: document.meta?.rating || 0,
					pageCount: document.pages.length,
					charte: document.meta?.charte,
					collectionBindings: [...pageCounts]
						.map(([name, pageCount]) => ({ name, pageCount }))
						.sort((a, b) => a.name.localeCompare(b.name)),
					locked: document.meta?.locked === true,
					updatedAt: timestamps.get(document.name),
					charteColor:
						colors?.primary ?? (colors ? Object.values(colors)[0] : undefined),
					emailDraftUrl: document.meta?.emailDraftUrl,
					emailDraftRole: document.meta?.emailDraftRole,
					...(document.pinnedAt ? { pinnedAt: document.pinnedAt } : {}),
				});
			}
			return list;
		}

		function workspaceDoc(
			name: string,
			structuredWorkspace: Document["meta"]["structuredWorkspace"],
		): Document {
			const doc = makeDoc(name, "Structured Workspaces/W");
			doc.meta.structuredWorkspace = structuredWorkspace;
			return doc;
		}

		async function variedStore() {
			const store = createSQLiteStore(":memory:");
			await store.saveCharte({
				name: "brand",
				tokens: { color: { accent: "#123456", primary: "#0055aa" } },
			} as never);
			const multi = makeDoc("multi", "reports/2026");
			multi.pages = [
				{
					id: "a",
					name: "A",
					elements: [],
					html: '<p data-id="x">marker-html</p>',
				},
				{
					id: "b",
					name: "B",
					elements: [],
					html: "<p>marker-html</p>",
					collection: { name: "clients" },
				},
				{ id: "c", name: "C", elements: [], html: "<p>marker-html</p>" },
			];
			multi.dataModel = "collection";
			multi.meta = {
				charte: "brand",
				rating: 3,
				locked: true,
				emailDraftUrl: "https://mail.example/draft",
				emailDraftRole: "body",
			};
			const pinned = makeDoc("pinned");
			pinned.pinnedAt = "2026-11-16T08:00:00.000Z";
			const blank = makeDoc("blank");
			blank.pages = [];
			const items = {
				workspaceId: "w",
				collectionId: "items",
				bindingId: "item",
			};
			const loadedItem = workspaceDoc("Item loaded", {
				role: "item",
				itemId: "one",
				...items,
			});
			const otherItem = workspaceDoc("Item stored", {
				role: "item",
				itemId: "two",
				...items,
			});
			await store.saveDocs([
				multi,
				pinned,
				blank,
				workspaceDoc("Template", {
					role: "template",
					workspaceId: "w",
					templateRoles: [],
				}),
				workspaceDoc("Index", {
					role: "collection",
					workspaceId: "w",
					collectionId: "items",
				}),
				loadedItem,
				otherItem,
			]);
			await store.saveDoc(makeDoc("later"));
			const docs = createDocuments({ store });
			await docs.loadAll();
			await docs.resolveOrLoad("Item loaded");
			return { store, docs };
		}

		const bySaveThenName = (store: Store) => async (documents: Document[]) => {
			const timestamps = await store.listTimestamps();
			return [...documents].sort((a, b) => {
				const [left, right] = [
					timestamps.get(a.name) ?? "",
					timestamps.get(b.name) ?? "",
				];
				if (left !== right) return left < right ? -1 : 1;
				return a.name < b.name ? -1 : 1;
			});
		};

		it("gives the list the full documents gave, with the page count in place of the element count", async () => {
			const { store, docs } = await variedStore();
			const full = (await store.loadAll({ withoutItemDocuments: true })).concat(
				docs.resolve("Item loaded") ?? [],
			);
			const sorted = await bySaveThenName(store)(full);
			const library = await docs.list();
			expect(JSON.parse(JSON.stringify(library))).toEqual(
				JSON.parse(
					JSON.stringify(
						await listFromFullDocuments(
							store,
							sorted.filter((doc) => !doc.meta.structuredWorkspace),
						),
					),
				),
			);
			const reader = await docs.list({ includeWorkspaceDocuments: true });
			expect(JSON.parse(JSON.stringify(reader))).toEqual(
				JSON.parse(JSON.stringify(await listFromFullDocuments(store, sorted))),
			);
			expect(reader.map((entry) => entry.name)).toContain("Item loaded");
			expect(reader.map((entry) => entry.name)).not.toContain("Item stored");
			const multi = library.find((entry) => entry.name === "multi");
			expect(multi).toMatchObject({
				pageCount: 3,
				charteColor: "#0055aa",
				collectionBindings: [{ name: "clients", pageCount: 1 }],
			});
			expect(multi).not.toHaveProperty("count");
			expect(library.find((entry) => entry.name === "blank")?.pageCount).toBe(
				1,
			);
			await store.close();
		});

		it("reads no full document and carries no page content", async () => {
			const { store, docs } = await variedStore();
			const loadAll = vi.spyOn(store, "loadAll");
			const loadOne = vi.spyOn(store, "loadOne");
			const loadById = vi.spyOn(store, "loadById");
			const library = await docs.list();
			const reader = await docs.list({ includeWorkspaceDocuments: true });
			expect(loadAll).not.toHaveBeenCalled();
			expect(loadOne).not.toHaveBeenCalled();
			expect(loadById).not.toHaveBeenCalled();
			expect(JSON.stringify([library, reader])).not.toContain("marker-html");
			await store.close();
		});

		it("lists a stored document the memory does not hold, and does not depend on the memory", async () => {
			const { store, docs } = await variedStore();
			const before = await docs.list();
			await store.saveDoc(makeDoc("outside"));
			expect(docs.resolve("outside")).toBeNull();
			expect((await docs.list()).map((entry) => entry.name)).toContain(
				"outside",
			);
			await store.deleteDoc("outside");
			expect(await createDocuments({ store }).list()).toEqual(before);
			await store.close();
		});
	});
});

/** What a method of the service gives, once awaited. */
type Given<F> = F extends (...args: never[]) => infer R ? Awaited<R> : never;

/** A table or a set of documents. */
type DocumentTable =
	| ReadonlyMap<unknown, Document>
	| ReadonlySet<Document>
	| readonly Document[]
	| Iterable<Document>;

/** The methods of the service that give a table or a set of documents. */
type TableMethods = {
	[K in keyof Documents]: [
		Extract<Given<Documents[K]>, DocumentTable>,
	] extends [never]
		? never
		: K;
}[keyof Documents];

describe("documents service contract", () => {
	it("gives no table nor set of documents, whatever the name of the method", () => {
		const none: [TableMethods] extends [never] ? true : false = true;
		expect(none).toBe(true);
		expect(Object.keys(createDocuments({ store: {} as Store }))).not.toContain(
			"all",
		);
	});

	it("refuses at compile time a modification that returns a promise", async () => {
		const store = createSQLiteStore(":memory:");
		const docs = createDocuments({ store });
		await docs.create(makeDoc("sync"));
		await expect(
			// @ts-expect-error A modification runs synchronously.
			docs.change("sync", async (document) => {
				document.meta.teamNotes = "late";
			}),
		).resolves.toMatchObject({ ok: true });
		await store.close();
	});
});
