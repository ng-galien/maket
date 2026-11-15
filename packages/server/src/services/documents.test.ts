import { createDocument } from "@maket/store";
import { createSQLiteStore } from "@maket/store-sqlite";
import { describe, expect, it, vi } from "vitest";
import { createDocuments } from "./documents.js";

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
	it("loadAll hydrates the in-memory registry from the store", () => {
		const store = createSQLiteStore(":memory:");
		store.saveDoc(makeDoc("a"));
		store.saveDoc(makeDoc("b"));

		const docs = createDocuments({ store });
		docs.loadAll();

		expect(docs.resolve("a")?.name).toBe("a");
		expect(docs.resolve("b")?.name).toBe("b");
		expect(docs.all().size).toBe(2);
		store.close();
	});

	it("resolve returns null for an unknown document", () => {
		const store = createSQLiteStore(":memory:");
		const docs = createDocuments({ store });
		expect(docs.resolve("missing")).toBeNull();
		store.close();
	});

	it("resolveOrLoad falls back to the store and caches the hit", () => {
		const store = createSQLiteStore(":memory:");
		store.saveDoc(makeDoc("persisted"));

		const docs = createDocuments({ store });
		// Not loaded yet
		expect(docs.all().size).toBe(0);

		const first = docs.resolveOrLoad("persisted");
		expect(first?.name).toBe("persisted");
		expect(docs.all().size).toBe(1); // cached

		// Second call returns cached instance (same reference)
		expect(docs.resolveOrLoad("persisted")).toBe(first);
		store.close();
	});

	it("persist writes the cached instance to the store", () => {
		const store = createSQLiteStore(":memory:");
		const docs = createDocuments({ store });
		const d = makeDoc("draft");
		docs.all().set(d.name, d);

		docs.persist("draft");

		const reloaded = store.loadOne("draft");
		expect(reloaded?.name).toBe("draft");
		store.close();
	});

	it("persist is a no-op when the document is not in memory", () => {
		const store = createSQLiteStore(":memory:");
		const docs = createDocuments({ store });
		// Should not throw
		docs.persist("ghost");
		expect(store.isEmpty()).toBe(true);
		store.close();
	});

	it("rejects an invalid state template and restores the cached document", () => {
		const store = createSQLiteStore(":memory:");
		const doc = makeDoc("living");
		const page = doc.pages[0];
		if (!page) throw new Error("Fixture page missing.");
		page.html = '<p data-id="title">{{ state.title }}</p>';
		store.saveDoc(doc);
		store.initializeDocumentState(
			doc.id,
			{
				type: "object",
				properties: { title: { type: "string" } },
				required: ["title"],
			},
			{ title: "Safe" },
		);
		const docs = createDocuments({ store });
		docs.loadAll();
		const cached = docs.resolve("living");
		if (!cached?.pages[0]) throw new Error("Fixture page missing.");
		cached.pages[0].html = '<p data-id="bad">{{ page.number }}</p>';

		expect(() => docs.persist("living")).toThrow(/state namespace/);
		expect(docs.resolve("living")?.pages[0]?.html).toContain("state.title");
		expect(store.loadOne("living")?.pages[0]?.html).toContain("state.title");
		store.close();
	});

	it("delete removes from both the store and memory", () => {
		const store = createSQLiteStore(":memory:");
		const d = makeDoc("to-delete");
		store.saveDoc(d);

		const docs = createDocuments({ store });
		docs.loadAll();

		docs.delete("to-delete");

		expect(docs.resolve("to-delete")).toBeNull();
		expect(store.loadOne("to-delete")).toBeNull();
		store.close();
	});

	it("protects Structured Workspace documents from generic deletion", () => {
		const store = createSQLiteStore(":memory:");
		const document = makeDoc("instance");
		document.meta.structuredWorkspace = {
			role: "item",
			workspaceId: "workspace-1",
			collectionId: "backlog",
			itemId: "item-1",
			bindingId: "task",
		};
		store.saveDoc(document);
		const docs = createDocuments({ store });
		docs.loadAll();

		expect(docs.delete("instance")).toBe(false);
		expect(docs.resolveOrLoad("instance")).not.toBeNull();
		expect(docs.delete("instance", { allowStructuredWorkspace: true })).toBe(
			true,
		);
		expect(docs.resolve("instance")).toBeNull();
		store.close();
	});

	it("omits every Workspace-owned resource from the Documents library", () => {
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
		store.saveDocs([a, b]);
		store.createStructuredWorkspace({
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
		docs.loadAll();

		const names = docs
			.list()
			.map((s) => s.name)
			.sort();
		expect(names).toEqual([]);
		store.close();
	});

	it("keeps item documents out of the boot load and the library listing, and loads them by id and name on demand", () => {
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
		store.saveDocs([item, index, makeDoc("Plain")]);
		const docs = createDocuments({ store });
		docs.loadAll();

		expect(docs.list().map((summary) => summary.name)).toEqual(["Plain"]);
		expect(docs.resolve("Item one")).toBeNull();
		const workspaceListing = () =>
			docs
				.list({ includeWorkspaceDocuments: true })
				.map((summary) => summary.name)
				.sort();
		expect(workspaceListing()).toEqual(["Plain", "W — Items"]);
		expect(docs.resolveById(item.id)?.name).toBe("Item one");
		expect(docs.resolveOrLoad("Item one")?.id).toBe(item.id);
		expect(docs.resolve("Item one")?.id).toBe(item.id);
		expect(workspaceListing()).toEqual(["Item one", "Plain", "W — Items"]);
		expect(docs.list().map((summary) => summary.name)).toEqual(["Plain"]);
		store.close();
	});

	it("restores cached categories when an atomic category move fails", () => {
		const store = createSQLiteStore(":memory:");
		store.saveDocs([
			makeDoc("root", "Products/Heroes"),
			makeDoc("child", "Products/Heroes/Portraits"),
		]);
		const docs = createDocuments({ store });
		docs.loadAll();
		vi.spyOn(store, "saveDocs").mockImplementationOnce(() => {
			throw new Error("transaction failed");
		});

		expect(() =>
			docs.moveCategory("Products/Heroes", "Campaigns/Heroes"),
		).toThrow("transaction failed");

		expect(docs.resolve("root")?.category).toBe("Products/Heroes");
		expect(docs.resolve("child")?.category).toBe("Products/Heroes/Portraits");
		expect(store.loadOne("root")?.category).toBe("Products/Heroes");
		store.close();
	});
});
