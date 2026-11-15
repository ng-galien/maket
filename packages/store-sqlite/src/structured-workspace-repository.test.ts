import type { Store } from "@maket/store";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSQLiteStore } from "./sqlite-store.js";

describe("Structured Workspace item rows", () => {
	let store: Store;

	beforeEach(async () => {
		store = createSQLiteStore(":memory:");
		await store.createStructuredWorkspace({
			id: "ws",
			name: "Rows",
			dataSchema: { type: "object" },
			representationSchema: { version: 1, collections: {} },
		});
		for (const id of ["one", "two"])
			await store.addStructuredWorkspaceItem("ws", {
				id,
				collectionId: "items",
				bindingId: "item",
				documentId: `doc-${id}`,
				documentName: `Row ${id}`,
				data: { title: id },
			});
	});

	afterEach(async () => {
		await store.close();
	});

	it("inserts last in the collection at revision 1 and reads one row with its data", async () => {
		expect(await store.loadStructuredWorkspaceItem("ws", "two")).toEqual({
			id: "two",
			sequence: 2,
			collectionId: "items",
			bindingId: "item",
			documentId: "doc-two",
			documentName: "Row two",
			data: { title: "two" },
			revision: 1,
		});
		expect(await store.loadStructuredWorkspaceItem("ws", "missing")).toBeNull();
		expect(
			await store.loadStructuredWorkspaceItemByDocumentName("Row one"),
		).toMatchObject({ workspaceId: "ws", item: { id: "one" } });
		expect(
			(
				await store.loadStructuredWorkspaceItemBatch({
					workspaceId: "ws",
					collectionId: "items",
					limit: 10,
				})
			).rows.map(({ id }) => id),
		).toEqual(["one", "two"]);
	});

	it("puts at the expected revision, else answers the current row", async () => {
		const written = await store.putStructuredWorkspaceItem("ws", "one", 1, {
			title: "edited",
		});
		expect(written).toMatchObject({
			written: true,
			item: { revision: 2, data: { title: "edited" } },
		});
		expect(
			await store.putStructuredWorkspaceItem("ws", "one", 1, { title: "late" }),
		).toMatchObject({
			written: false,
			current: { revision: 2, data: { title: "edited" } },
		});
		expect(
			await store.putStructuredWorkspaceItem("ws", "missing", 1, {}),
		).toEqual({
			written: false,
			current: null,
		});
	});

	it("deletes at the expected revision when given and never gives a sequence twice", async () => {
		const add = async (id: string) =>
			await store.addStructuredWorkspaceItem("ws", {
				id,
				collectionId: "items",
				bindingId: "item",
				documentId: `doc-${id}`,
				documentName: `Row ${id}`,
				data: { title: id },
			});
		expect(await store.deleteStructuredWorkspaceItem("ws", "one", 5)).toBe(
			false,
		);
		expect(await store.deleteStructuredWorkspaceItem("ws", "one", 1)).toBe(
			true,
		);
		expect(
			(await store.loadStructuredWorkspaceItem("ws", "two"))?.sequence,
		).toBe(2);
		expect((await add("three")).sequence).toBe(3);
		expect(await store.deleteStructuredWorkspaceItem("ws", "three")).toBe(true);
		expect(await store.deleteStructuredWorkspaceItem("ws", "two")).toBe(true);
		expect(await store.deleteStructuredWorkspaceItem("ws", "two")).toBe(false);
		expect((await add("four")).sequence).toBe(4);
		expect((await store.loadStructuredWorkspace("ws"))?.itemCounts).toEqual({
			items: 1,
		});
	});
});
