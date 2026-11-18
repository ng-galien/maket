import { createDocument } from "@maket/store";
import { createSQLiteStore } from "@maket/store-sqlite";
import { describe, expect, it, vi } from "vitest";
import { createBus } from "./bus.js";
import { createCollectionCursors } from "./collection-cursor.js";
import { createCollections } from "./collections.js";
import { createDocuments } from "./documents.js";

const clientSchema = {
	type: "object",
	properties: { client_name: { type: "string" } },
	required: ["client_name"],
	additionalProperties: false,
};

async function makeDeps() {
	const store = createSQLiteStore(":memory:");
	const bus = createBus();
	const documents = createDocuments({ store });
	const collections = createCollections({ store, bus, documents });
	const cursors = createCollectionCursors({ bus, documents, store });
	await collections.save({
		name: "clients",
		schema: clientSchema,
		members: [
			{ id: "member_1", position: 0, data: { client_name: "Acme" } },
			{ id: "member_2", position: 1, data: { client_name: "Globex" } },
		],
	});
	const doc = createDocument({
		name: "poster",
		canvas: {
			format: "A4",
			orientation: "portrait",
			w: 210,
			h: 297,
			bg: "#fff",
		},
		pages: [
			{
				id: "page_1",
				name: "Page 1",
				elements: [],
				collection: { name: "clients" },
			},
			{ id: "page_2", name: "Page 2", elements: [] },
		],
	});
	await store.saveDoc(doc);
	await documents.loadAll();
	return { store, bus, documents, collections, cursors };
}

describe("CollectionCursors service", () => {
	it("defaults a bound page to single-row mode on the first row", async () => {
		const { store, cursors } = await makeDeps();
		expect(await cursors.resolve("poster", 0)).toEqual({
			docName: "poster",
			pageIndex: 0,
			collection: "clients",
			mode: "rendered",
			memberId: "member_1",
		});
		await store.close();
	});

	it("restores the page render mode and row after recreating the service", async () => {
		const { store, cursors } = await makeDeps();
		await cursors.set("poster", 0, { mode: "all", memberId: "member_2" });

		const bus = createBus();
		const documents = createDocuments({ store });
		await documents.loadAll();
		const restored = createCollectionCursors({ bus, documents, store });

		expect(await restored.resolve("poster", 0)).toEqual({
			docName: "poster",
			pageIndex: 0,
			collection: "clients",
			mode: "all",
			memberId: "member_2",
		});
		await store.close();
	});

	it("returns null for unbound pages and unknown documents", async () => {
		const { store, cursors } = await makeDeps();
		expect(await cursors.resolve("poster", 1)).toBeNull();
		expect(await cursors.resolve("ghost", 0)).toBeNull();
		await store.close();
	});

	it("moves mode and member independently and emits on change", async () => {
		const { store, bus, cursors } = await makeDeps();
		const changed = vi.fn();
		bus.on("collection-cursor:changed", changed);

		const moved = await cursors.set("poster", 0, { mode: "all" });
		expect(moved.mode).toBe("all");
		expect(moved.memberId).toBe("member_1");
		expect(changed).toHaveBeenCalledTimes(1);

		const onRow = await cursors.set("poster", 0, { memberId: "member_2" });
		expect(onRow.mode).toBe("all");
		expect(onRow.memberId).toBe("member_2");
		expect(changed).toHaveBeenCalledTimes(2);

		await cursors.set("poster", 0, { memberId: "member_2" });
		expect(changed).toHaveBeenCalledTimes(2);
		await store.close();
	});

	it("rejects unknown rows, unbound pages and missing documents", async () => {
		const { store, cursors } = await makeDeps();
		await expect(
			cursors.set("poster", 0, { memberId: "ghost" }),
		).rejects.toThrow('Row "ghost" not found');
		await expect(cursors.set("poster", 1, { mode: "all" })).rejects.toThrow(
			"has no data source",
		);
		await expect(cursors.set("ghost", 0, { mode: "all" })).rejects.toThrow(
			'Document "ghost" not found',
		);
		await expect(cursors.set("poster", 9, { mode: "all" })).rejects.toThrow(
			"Page 10 not found",
		);
		await store.close();
	});

	it("keeps cursors independent per page and per document", async () => {
		const { store, documents, cursors } = await makeDeps();
		const doc = createDocument({
			name: "flyer",
			canvas: {
				format: "A5",
				orientation: "portrait",
				w: 148,
				h: 210,
				bg: "#fff",
			},
			pages: [
				{
					id: "page_1",
					name: "Page 1",
					elements: [],
					collection: { name: "clients" },
				},
			],
		});
		await store.saveDoc(doc);
		await documents.loadAll();

		await cursors.set("poster", 0, { mode: "rendered", memberId: "member_2" });
		expect((await cursors.resolve("flyer", 0))?.mode).toBe("rendered");
		expect((await cursors.resolve("flyer", 0))?.memberId).toBe("member_1");
		expect((await cursors.resolve("poster", 0))?.memberId).toBe("member_2");
		await store.close();
	});

	it("keeps each cursor attached to its page across reorder and removal", async () => {
		const { store, bus, documents, cursors } = await makeDeps();
		const doc = documents.resolve("poster");
		if (!doc) throw new Error("fixture document missing");
		await documents.change("poster", (current) => {
			const secondPage = current.pages[1];
			if (!secondPage) throw new Error("fixture page missing");
			current.pages[1] = {
				...secondPage,
				id: "page_2",
				collection: { name: "clients" },
			};
		});
		await cursors.set("poster", 0, { mode: "rendered", memberId: "member_1" });
		await cursors.set("poster", 1, { mode: "rendered", memberId: "member_2" });

		await documents.change("poster", (current) => {
			current.pages.reverse();
		});
		await bus.emit("document:loaded", { docName: doc.name });

		expect((await cursors.resolve("poster", 0))?.memberId).toBe("member_2");
		expect((await cursors.resolve("poster", 1))?.memberId).toBe("member_1");

		await documents.change("poster", (current) => {
			current.pages.splice(0, 1);
		});
		await bus.emit("document:loaded", { docName: doc.name });

		expect(await cursors.snapshot()).toEqual([
			expect.objectContaining({
				pageIndex: 0,
				memberId: "member_1",
			}),
		]);
		await store.close();
	});

	it("clamps the member when the current row disappears", async () => {
		const { store, bus, collections, cursors } = await makeDeps();
		const changed = vi.fn();
		await cursors.set("poster", 0, { mode: "rendered", memberId: "member_2" });
		bus.on("collection-cursor:changed", changed);

		await collections.deleteRow("clients", "member_2");

		expect(changed).toHaveBeenCalled();
		expect((await cursors.resolve("poster", 0))?.memberId).toBe("member_1");
		await store.close();
	});

	it("returns to template mode when the last row disappears", async () => {
		const { store, collections, cursors } = await makeDeps();
		await cursors.set("poster", 0, { mode: "rendered", memberId: "member_2" });

		await collections.deleteRow("clients", "member_2");
		await collections.deleteRow("clients", "member_1");

		expect(await cursors.resolve("poster", 0)).toEqual(
			expect.objectContaining({ mode: "template", memberId: null }),
		);
		await store.close();
	});

	it("rejects rendered and all modes for an empty collection", async () => {
		const { store, collections, cursors } = await makeDeps();
		await collections.save({
			name: "empty",
			schema: clientSchema,
			members: [],
		});
		await collections.bindPage("poster", 1, "empty");

		await expect(
			cursors.set("poster", 1, { mode: "rendered" }),
		).rejects.toThrow('Collection "empty" has no rows');
		await expect(cursors.set("poster", 1, { mode: "all" })).rejects.toThrow(
			'Collection "empty" has no rows',
		);
		expect(await cursors.resolve("poster", 1)).toEqual(
			expect.objectContaining({ mode: "template", memberId: null }),
		);
		await store.close();
	});

	it("drops the cursor when the page binding is cleared", async () => {
		const { store, collections, cursors } = await makeDeps();
		await cursors.set("poster", 0, { mode: "all" });

		await collections.clearPageBinding("poster", 0);

		expect(await cursors.resolve("poster", 0)).toBeNull();
		expect(await cursors.snapshot()).toEqual([]);
		await store.close();
	});

	it("resets the cursor when the page is rebound to another collection", async () => {
		const { store, collections, cursors } = await makeDeps();
		await collections.save({
			name: "products",
			schema: clientSchema,
			members: [{ id: "p_1", position: 0, data: { client_name: "Widget" } }],
		});
		await cursors.set("poster", 0, { mode: "rendered", memberId: "member_2" });

		await collections.bindPage("poster", 0, "products");

		expect(await cursors.resolve("poster", 0)).toEqual(
			expect.objectContaining({
				collection: "products",
				mode: "rendered",
				memberId: "p_1",
			}),
		);
		await store.close();
	});

	it("snapshots every bound page across loaded documents", async () => {
		const { store, cursors } = await makeDeps();
		await cursors.set("poster", 0, { mode: "all" });
		expect(await cursors.snapshot()).toEqual([
			expect.objectContaining({
				docName: "poster",
				pageIndex: 0,
				collection: "clients",
				mode: "all",
			}),
		]);
		await store.close();
	});
});
