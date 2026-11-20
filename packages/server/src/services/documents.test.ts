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
	it("reads each stored document from the Store at its first use", async () => {
		const store = createSQLiteStore(":memory:");
		await store.saveDoc(makeDoc("a"));
		await store.saveDoc(makeDoc("b"));

		const docs = createDocuments({ store });
		expect((await docs.resolveOrLoad("a"))?.name).toBe("a");
		expect((await docs.resolveOrLoad("b"))?.name).toBe("b");
		await store.close();
	});

	it("resolve returns null for an unknown document", async () => {
		const store = createSQLiteStore(":memory:");
		const docs = createDocuments({ store });
		expect(await docs.resolveOrLoad("missing")).toBeNull();
		await store.close();
	});

	it("resolveOrLoad falls back to the store and caches the hit", async () => {
		const store = createSQLiteStore(":memory:");
		await store.saveDoc(makeDoc("persisted"));

		const docs = createDocuments({ store });
		const first = await docs.resolveOrLoad("persisted");
		expect(first?.name).toBe("persisted");
		expect(await docs.resolveOrLoad("persisted")).toBe(first);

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
		expect(await docs.resolveOrLoad("draft")).toBe(d);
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
		const cached = await docs.resolveOrLoad("living");
		if (!cached?.pages[0]) throw new Error("Fixture page missing.");
		await expect(
			docs.change("living", (document) => {
				const first = document.pages[0];
				if (first) first.html = '<p data-id="bad">{{ page.number }}</p>';
			}),
		).rejects.toThrow(/state namespace/);
		expect((await docs.resolveOrLoad("living"))?.pages[0]?.html).toContain(
			"state.title",
		);
		expect((await store.loadOne("living"))?.pages[0]?.html).toContain(
			"state.title",
		);
		await store.close();
	});

	it("releases a document whose failed write cannot be restored, and reads it again from the Store", async () => {
		const store = createSQLiteStore(":memory:");
		await store.saveDoc(makeDoc("fragile"));
		const docs = createDocuments({ store });
		const cached = await docs.resolveOrLoad("fragile");
		if (!cached) throw new Error("Fixture document missing.");
		const saveDoc = vi
			.spyOn(store, "saveDoc")
			.mockRejectedValueOnce(new Error("write lost"));
		const loadOne = vi
			.spyOn(store, "loadOne")
			.mockRejectedValueOnce(new Error("read lost"));
		await expect(
			docs.change("fragile", (document) => {
				document.meta.designNotes = "never written";
			}),
		).rejects.toThrow("write lost");
		saveDoc.mockRestore();
		loadOne.mockRestore();
		const loadById = vi.spyOn(store, "loadById");
		const reread = await docs.resolveOrLoad("fragile");
		expect(loadById).toHaveBeenCalledOnce();
		expect(reread?.meta.designNotes).toBeUndefined();
		expect(reread?.meta).toEqual((await store.loadOne("fragile"))?.meta);
		await store.close();
	});

	it("releases a document of a failed exclusive operation that the Store cannot read back, and restores the others", async () => {
		const store = createSQLiteStore(":memory:");
		await store.saveDoc(makeDoc("first"));
		await store.saveDoc(makeDoc("second"));
		const docs = createDocuments({ store });
		const first = await docs.resolveOrLoad("first");
		const second = await docs.resolveOrLoad("second");
		if (!first || !second) throw new Error("Fixture documents missing.");
		const loadOne = vi
			.spyOn(store, "loadOne")
			.mockRejectedValueOnce(new Error("read lost"));
		await expect(
			docs.exclusive(async () => {
				await docs.change("first", (document) => {
					document.meta.designNotes = "[written first]";
				});
				await docs.change("second", (document) => {
					document.meta.designNotes = "[written second]";
				});
				first.meta.teamNotes = "[never written]";
				second.meta.teamNotes = "[never written]";
				throw new Error("operation failed");
			}),
		).rejects.toThrow("operation failed");
		loadOne.mockRestore();
		const loadById = vi.spyOn(store, "loadById");
		const rereadFirst = await docs.resolveOrLoad("first");
		expect(loadById).toHaveBeenCalledOnce();
		expect(rereadFirst?.meta.designNotes).toBe("[written first]");
		expect(rereadFirst?.meta.teamNotes).toBeUndefined();
		const restoredSecond = await docs.resolveOrLoad("second");
		expect(loadById).toHaveBeenCalledOnce();
		expect(restoredSecond?.meta.designNotes).toBe("[written second]");
		expect(restoredSecond?.meta.teamNotes).toBeUndefined();
		await store.close();
	});

	it("delete removes from both the store and memory", async () => {
		const store = createSQLiteStore(":memory:");
		const d = makeDoc("to-delete");
		await store.saveDoc(d);

		const docs = createDocuments({ store });
		await docs.delete("to-delete");

		expect(await docs.resolveOrLoad("to-delete")).toBeNull();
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
		expect(await docs.delete("instance")).toBe(false);
		expect(await docs.resolveOrLoad("instance")).not.toBeNull();
		expect(
			await docs.delete("instance", { allowStructuredWorkspace: true }),
		).toBe(true);
		expect(await docs.resolveOrLoad("instance")).toBeNull();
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
		const names = (await docs.list()).map((s) => s.name).sort();
		expect(names).toEqual([]);
		await store.close();
	});

	it("keeps item documents out of the library and the reader listings, loaded or not, and loads them by id and name on demand", async () => {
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
		expect((await docs.list()).map((summary) => summary.name)).toEqual([
			"Plain",
		]);
		const workspaceListing = async () =>
			(await docs.list({ includeWorkspaceDocuments: true }))
				.map((summary) => summary.name)
				.sort();
		expect(await workspaceListing()).toEqual(["Plain", "W — Items"]);
		expect((await docs.resolveById(item.id))?.name).toBe("Item one");
		expect((await docs.resolveOrLoad("Item one"))?.id).toBe(item.id);
		expect((await docs.resolveOrLoad("Item one"))?.id).toBe(item.id);
		expect(await workspaceListing()).toEqual(["Plain", "W — Items"]);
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
		vi.spyOn(store, "setDocumentCategories").mockImplementationOnce(() => {
			throw new Error("transaction failed");
		});

		await expect(
			docs.moveCategory("Products/Heroes", "Campaigns/Heroes"),
		).rejects.toThrow("transaction failed");

		expect((await docs.resolveOrLoad("root"))?.category).toBe(
			"Products/Heroes",
		);
		expect((await docs.resolveOrLoad("child"))?.category).toBe(
			"Products/Heroes/Portraits",
		);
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
			expect(await docs.resolveOrLoad("Item loaded")).not.toBeNull();
			const full: Document[] = [];
			for (const name of await store.listDocumentNames({
				withoutItemDocuments: true,
			})) {
				const doc = await store.loadOne(name);
				if (doc) full.push(doc);
			}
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
			expect(reader.map((entry) => entry.name)).not.toContain("Item loaded");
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
			const loadOne = vi.spyOn(store, "loadOne");
			const loadById = vi.spyOn(store, "loadById");
			const library = await docs.list();
			const reader = await docs.list({ includeWorkspaceDocuments: true });
			expect(loadOne).not.toHaveBeenCalled();
			expect(loadById).not.toHaveBeenCalled();
			expect(JSON.stringify([library, reader])).not.toContain("marker-html");
			await store.close();
		});

		it("lists a stored document the memory does not hold, and does not depend on the memory", async () => {
			const { store, docs } = await variedStore();
			const before = await docs.list();
			await store.saveDoc(makeDoc("outside"));
			expect((await docs.list()).map((entry) => entry.name)).toContain(
				"outside",
			);
			await store.deleteDoc("outside");
			expect(await createDocuments({ store }).list()).toEqual(before);
			await store.close();
		});
	});
});

/** A Store that counts the reads of a whole document, by name or id. */
function countingStore() {
	const store = createSQLiteStore(":memory:");
	const reads: string[] = [];
	const loadOne = store.loadOne.bind(store);
	const loadById = store.loadById.bind(store);
	vi.spyOn(store, "loadOne").mockImplementation(async (name) => {
		const found = await loadOne(name);
		if (found) reads.push(found.name);
		return found;
	});
	vi.spyOn(store, "loadById").mockImplementation(async (id) => {
		const found = await loadById(id);
		if (found) reads.push(found.name);
		return found;
	});
	return { store, reads };
}

function bounded(store: Store, size: number): Documents {
	return createDocuments({ store, config: { DOCUMENT_CACHE_SIZE: size } });
}

/** A promise and the function that settles it. */
function gate() {
	let open: () => void = () => {};
	const opened = new Promise<void>((resolve) => {
		open = resolve;
	});
	return { opened, open };
}

/** Fail when `work` has not ended within `ms` milliseconds. */
async function within<T>(work: Promise<T>, ms = 2000): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			work,
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => reject(new Error("waited too long")), ms);
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
}

function pagedDoc(name: string, pages = 2) {
	return createDocument({
		name,
		canvas: {
			format: "A4",
			orientation: "portrait",
			w: 210,
			h: 297,
			bg: "#fff",
		},
		pages: Array.from({ length: pages }, (_, index) => ({
			id: `${name}-${index + 1}`,
			name: `Page ${index + 1}`,
			elements: [],
			html: `<p>${name} ${index + 1}</p>`,
		})),
	});
}

describe("documents service — bounded memory", () => {
	it("releases the least recently used documents beyond the bound, and modifies each afterwards", async () => {
		const { store, reads } = countingStore();
		const names = ["a", "b", "c", "d", "e"];
		for (const name of names) await store.saveDoc(makeDoc(name));
		const docs = bounded(store, 3);
		for (const name of names) await docs.resolveOrLoad(name);
		reads.length = 0;
		await docs.resolveOrLoad("e");
		expect(reads).toEqual([]);
		await docs.resolveOrLoad("a");
		await docs.resolveOrLoad("b");
		expect(reads).toEqual(["a", "b"]);
		for (const name of names) {
			const changed = await docs.change(name, (document) => {
				document.meta.teamNotes = `changed ${name}`;
			});
			expect(changed.ok).toBe(true);
		}
		for (const name of names)
			expect((await store.loadOne(name))?.meta.teamNotes).toBe(
				`changed ${name}`,
			);
		await store.close();
	});

	it("makes a document read again the most recently used one", async () => {
		const { store, reads } = countingStore();
		for (const name of ["a", "b", "c"]) await store.saveDoc(makeDoc(name));
		const docs = bounded(store, 2);
		await docs.resolveOrLoad("a");
		await docs.resolveOrLoad("b");
		await docs.resolveOrLoad("a");
		await docs.resolveOrLoad("c");
		reads.length = 0;
		await docs.resolveOrLoad("a");
		await docs.resolveOrLoad("c");
		expect(reads).toEqual([]);
		await docs.resolveOrLoad("b");
		expect(reads).toEqual(["b"]);
		await store.close();
	});

	it("reads the Store again for a released document and not for a kept one", async () => {
		const { store, reads } = countingStore();
		for (const name of ["first", "second", "third"])
			await store.saveDoc(makeDoc(name));
		const docs = bounded(store, 2);
		for (const name of ["first", "second", "third"])
			await docs.resolveOrLoad(name);
		reads.length = 0;
		await docs.resolveOrLoad("third");
		expect(reads).toEqual([]);
		await docs.resolveOrLoad("first");
		expect(reads).toEqual(["first"]);
		await store.close();
	});

	it("writes, renames, deletes, pins, unpins and focuses a document absent from memory as one in memory", async () => {
		const run = async (warm: boolean) => {
			const store = createSQLiteStore(":memory:");
			for (const name of ["changed", "renamed", "deleted", "pinned", "focused"])
				await store.saveDoc(pagedDoc(name));
			const docs = bounded(store, 1);
			if (warm)
				for (const name of ["changed", "renamed", "deleted", "pinned"])
					await docs.resolveOrLoad(name);
			const outcome = await docs.change("changed", (document) => {
				document.meta.teamNotes = "noted";
				return document.name;
			});
			const created = await docs.create(makeDoc("created"));
			const renamed = await docs.rename("renamed", "renamed later");
			const deleted = await docs.delete("deleted");
			const pinned = await docs.pin("pinned");
			const unpinned = await docs.unpin("pinned");
			const focused = await docs.focus("focused", 1);
			const missingPage = await docs.focus("focused", 5);
			const result = {
				outcome: outcome.ok ? outcome.value : outcome,
				created: created.name,
				renamed,
				deleted,
				pinned: pinned?.name,
				unpinned: unpinned?.pinnedAt,
				focused: focused === "page-missing" ? focused : focused?.activePage,
				missingPage,
				stored: {
					changed: (await store.loadOne("changed"))?.meta.teamNotes,
					created: (await store.loadOne("created"))?.name,
					renamed: (await store.loadOne("renamed later"))?.name,
					oldName: await store.loadOne("renamed"),
					deleted: await store.loadOne("deleted"),
					pinned: (await store.loadOne("pinned"))?.pinnedAt,
					focused: (await store.loadOne("focused"))?.activePage,
				},
			};
			await store.close();
			return result;
		};
		const cold = await run(false);
		expect(cold).toEqual(await run(true));
		expect(cold).toMatchObject({
			outcome: "changed",
			renamed: "renamed",
			deleted: true,
			focused: 1,
			missingPage: "page-missing",
			stored: { changed: "noted", focused: 1, deleted: null },
		});
	});

	it("reads after a refresh the stored state of a document absent from memory that the Store renamed, then deleted", async () => {
		const store = createSQLiteStore(":memory:");
		await store.saveDoc(makeDoc("before"));
		const docs = bounded(store, 1);
		await store.renameDoc("before", "after");
		await docs.refresh([{ from: "before", to: "after" }]);
		expect(await docs.resolveOrLoad("before")).toBeNull();
		expect((await docs.resolveOrLoad("after"))?.name).toBe("after");
		await store.saveDoc(makeDoc("other"));
		await docs.resolveOrLoad("other");
		await store.deleteDoc("after");
		await docs.refresh(["after"]);
		expect(await docs.resolveOrLoad("after")).toBeNull();
		await store.close();
	});

	it("keeps every one of twenty concurrent modifications while the memory releases the document", async () => {
		const store = createSQLiteStore(":memory:");
		await store.saveDoc(makeDoc("A"));
		for (const name of ["B", "C", "D"]) await store.saveDoc(makeDoc(name));
		const docs = bounded(store, 1);
		const work: Promise<unknown>[] = [];
		for (let index = 0; index < 20; index++) {
			work.push(
				docs.change("A", (document) => {
					document.meta.teamNotes = `${document.meta.teamNotes ?? ""}[${index}]`;
				}),
			);
			work.push(docs.resolveOrLoad(["B", "C", "D"][index % 3] ?? "B"));
		}
		await within(Promise.all(work));
		const notes = (await store.loadOne("A"))?.meta.teamNotes ?? "";
		for (let index = 0; index < 20; index++)
			expect(notes).toContain(`[${index}]`);
		expect((await docs.resolveOrLoad("A"))?.meta.teamNotes).toBe(notes);
		await store.close();
	});

	it("caches the copy a queued modification wrote when a read of the absent document waited behind it", async () => {
		const store = createSQLiteStore(":memory:");
		await store.saveDoc(makeDoc("A"));
		await store.saveDoc(makeDoc("other"));
		const docs = bounded(store, 1);
		const saving = gate();
		const saveDoc = store.saveDoc.bind(store);
		vi.spyOn(store, "saveDoc").mockImplementation(async (document) => {
			await saving.opened;
			await saveDoc(document);
		});
		const first = docs.change("A", (document) => {
			document.meta.teamNotes = "first";
		});
		await new Promise((resolve) => setTimeout(resolve, 10));
		const read = docs.resolveOrLoad("A");
		saving.open();
		await first;
		expect((await read)?.meta.teamNotes).toBe("first");
		await docs.resolveOrLoad("other");
		await docs.change("A", (document) => {
			document.meta.designNotes = "second";
		});
		const stored = await store.loadOne("A");
		expect([stored?.meta.teamNotes, stored?.meta.designNotes]).toEqual([
			"first",
			"second",
		]);
		await store.close();
	});

	it("applies a modification given a held object to the current copy once the object was released", async () => {
		const store = createSQLiteStore(":memory:");
		await store.saveDoc(makeDoc("A"));
		await store.saveDoc(makeDoc("B"));
		const docs = bounded(store, 1);
		const held = await docs.resolveOrLoad("A");
		if (!held) throw new Error("A is stored");
		await docs.resolveOrLoad("B");
		await docs.change("A", (document) => {
			document.meta.teamNotes = "by another call";
		});
		await docs.resolveOrLoad("B");
		await docs.change(held, (document) => {
			document.meta.designNotes = "by the holder";
		});
		const stored = await store.loadOne("A");
		expect([stored?.meta.teamNotes, stored?.meta.designNotes]).toEqual([
			"by another call",
			"by the holder",
		]);
		await store.close();
	});

	it("holds the cached document during a broadcast, keeps it beyond the bound, and comes back under the bound at the end", async () => {
		const { store, reads } = countingStore();
		for (const name of ["A", "B", "C"]) await store.saveDoc(makeDoc(name));
		const docs = bounded(store, 1);
		const saving = gate();
		const saveDoc = store.saveDoc.bind(store);
		vi.spyOn(store, "saveDoc").mockImplementationOnce(async (document) => {
			await saving.opened;
			await saveDoc(document);
		});
		const queued = docs.change("A", (document) => {
			document.meta.teamNotes = "queued";
		});
		await new Promise((resolve) => setTimeout(resolve, 10));
		const using = gate();
		const seen: string[] = [];
		const holding = docs.hold("A", async (document) => {
			seen.push(document?.meta.teamNotes ?? "");
			await using.opened;
			seen.push(document?.meta.designNotes ?? "");
			return document;
		});
		saving.open();
		await queued;
		await new Promise((resolve) => setTimeout(resolve, 10));
		await docs.change("A", (document) => {
			document.meta.designNotes = "during";
		});
		await docs.resolveOrLoad("B");
		await docs.resolveOrLoad("C");
		reads.length = 0;
		const current = await docs.resolveOrLoad("A");
		expect(reads).toEqual([]);
		using.open();
		const held = await holding;
		expect(seen).toEqual(["queued", "during"]);
		expect(held).toBe(current);
		reads.length = 0;
		await docs.resolveOrLoad("C");
		await docs.resolveOrLoad("A");
		expect(reads).toEqual(["C", "A"]);
		await store.close();
	});

	it("releases no document while a modification is queued or an exclusive operation runs", async () => {
		const { store, reads } = countingStore();
		for (const name of ["A", "B", "C"]) await store.saveDoc(makeDoc(name));
		const docs = bounded(store, 1);
		const saving = gate();
		const saveDoc = store.saveDoc.bind(store);
		vi.spyOn(store, "saveDoc").mockImplementationOnce(async (document) => {
			await saving.opened;
			await saveDoc(document);
		});
		const queued = docs.change("A", (document) => {
			document.meta.teamNotes = "queued";
		});
		await new Promise((resolve) => setTimeout(resolve, 10));
		await docs.resolveOrLoad("B");
		reads.length = 0;
		saving.open();
		await queued;
		expect(reads).toEqual([]);
		const inside = gate();
		const exclusive = docs.exclusive(async () => {
			await docs.resolveOrLoad("B");
			await docs.resolveOrLoad("C");
			await inside.opened;
			reads.length = 0;
			await docs.resolveOrLoad("B");
			await docs.resolveOrLoad("C");
			return [...reads];
		});
		await new Promise((resolve) => setTimeout(resolve, 10));
		inside.open();
		expect(await exclusive).toEqual([]);
		reads.length = 0;
		await docs.resolveOrLoad("B");
		expect(reads).toEqual(["B"]);
		await store.close();
	});

	it("an exclusive operation waits for an admitted read and a held-back read passes after it", async () => {
		const store = createSQLiteStore(":memory:");
		for (const name of ["X", "Y", "Z"]) await store.saveDoc(makeDoc(name));
		const docs = bounded(store, 1);
		const slow = gate();
		const saveDoc = store.saveDoc.bind(store);
		vi.spyOn(store, "saveDoc").mockImplementationOnce(async (document) => {
			await slow.opened;
			await saveDoc(document);
		});
		const loadById = store.loadById.bind(store);
		const slowRead = gate();
		vi.spyOn(store, "loadById").mockImplementation(async (id) => {
			const found = await loadById(id);
			if (found?.name === "Y") await slowRead.opened;
			return found;
		});
		const order: string[] = [];
		let guarded: Promise<unknown> | undefined;
		const modification = docs.change("X", (document) => {
			guarded = docs.resolveOrLoad("Y").catch((error: unknown) => error);
			document.meta.teamNotes = "x";
		});
		const admittedRead = docs.resolveOrLoad("Y");
		await new Promise((resolve) => setTimeout(resolve, 10));
		const exclusive = docs.exclusive(async () => {
			order.push("exclusive");
		});
		await new Promise((resolve) => setTimeout(resolve, 10));
		const heldBack = docs.resolveOrLoad("Z").then((document) => {
			order.push("Z");
			return document;
		});
		slow.open();
		slowRead.open();
		await within(
			Promise.all([modification, admittedRead, exclusive, heldBack]),
		);
		expect(order).toEqual(["exclusive", "Z"]);
		expect(String(await guarded)).toMatch(
			/asked during a modification of another document/,
		);
		await store.close();
	});

	it("a queued task never waits for another queue", async () => {
		const store = createSQLiteStore(":memory:");
		for (const name of ["X", "Y"]) await store.saveDoc(makeDoc(name));
		const docs = bounded(store, 1);
		const slow = gate();
		const saveDoc = store.saveDoc.bind(store);
		vi.spyOn(store, "saveDoc").mockImplementationOnce(async (document) => {
			await slow.opened;
			await saveDoc(document);
		});
		const onY = docs.change("Y", (document) => {
			document.meta.teamNotes = "y";
		});
		await new Promise((resolve) => setTimeout(resolve, 10));
		let guarded: Promise<unknown> | undefined;
		const onX = docs.change("X", (document) => {
			guarded = docs
				.change("Y", (other) => {
					other.meta.designNotes = "from X";
				})
				.catch((error: unknown) => error);
			document.meta.teamNotes = "x";
		});
		await within(onX);
		expect(String(await guarded)).toMatch(
			/asked during a modification of another document/,
		);
		slow.open();
		await within(onY);
		expect((await store.loadOne("Y"))?.meta.designNotes).toBeUndefined();
		expect((await store.loadOne("X"))?.meta.teamNotes).toBe("x");
		await store.close();
	});

	it("a listener reads a document absent from memory after a change and inside an exclusive operation", async () => {
		const store = createSQLiteStore(":memory:");
		for (const name of ["X", "Y", "Z"]) await store.saveDoc(makeDoc(name));
		const docs = bounded(store, 1);
		const listener = async () => (await docs.resolveOrLoad("Y"))?.name;
		const slow = gate();
		const saveDoc = store.saveDoc.bind(store);
		const done = await docs.change("X", (document) => {
			document.meta.teamNotes = "x";
		});
		expect(done.ok).toBe(true);
		vi.spyOn(store, "saveDoc").mockImplementationOnce(async (document) => {
			await slow.opened;
			await saveDoc(document);
		});
		const busyY = docs.change("Y", (document) => {
			document.meta.teamNotes = "y";
		});
		await new Promise((resolve) => setTimeout(resolve, 10));
		const afterChange = listener();
		slow.open();
		expect(await within(afterChange)).toBe("Y");
		await busyY;
		await docs.resolveOrLoad("Z");
		const insideExclusive = await within(
			docs.exclusive(async () => await listener()),
		);
		expect(insideExclusive).toBe("Y");
		expect((await docs.resolveOrLoad("Y"))?.meta.teamNotes).toBe("y");
		await store.close();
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

/** Whether a parameter is exactly a document a caller already holds,
 * possibly null: neither a name, nor an identifier, nor nothing. */
type HeldDocument<P> = [P] extends [Document | null | undefined]
	? [Document] extends [P]
		? true
		: false
	: false;

/** The methods of an interface that give a document at once, without a
 * promise, from anything but a document their caller holds: a lookup with no
 * fallback to the Store, whatever its name and its parameters. */
type SynchronousLookupsOf<I> = {
	[K in keyof I]: I[K] extends (...args: infer A) => infer R
		? [Extract<R, Document>] extends [never]
			? never
			: HeldDocument<A[0]> extends true
				? never
				: K
		: never;
}[keyof I];

type SynchronousLookups = SynchronousLookupsOf<Documents>;

/** Lookups the contract refuses, each found by the check above. */
interface RefusedLookups {
	resolve(name: string): Document | null;
	byId(id: string): Document | undefined;
	find(target: string | Document): Document | undefined;
	named(name: string | null): Document | null;
	first(): Document;
	view(doc: Document | null, focusPage?: number): Document | null;
}

describe("documents service contract", () => {
	it("gives no document at once from a name or an id, whatever the name of the method", () => {
		const none: [SynchronousLookups] extends [never] ? true : false = true;
		expect(none).toBe(true);
	});

	it("finds a synchronous lookup by name or id whatever its parameters, and lets a view of a held document pass", () => {
		const found: [SynchronousLookupsOf<RefusedLookups>] extends [
			"resolve" | "byId" | "find" | "named" | "first",
		]
			? ["resolve" | "byId" | "find" | "named" | "first"] extends [
					SynchronousLookupsOf<RefusedLookups>,
				]
				? true
				: false
			: false = true;
		expect(found).toBe(true);
	});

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
