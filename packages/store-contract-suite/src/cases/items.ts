import type { Store } from "@maket/store";
import { expect } from "vitest";
import { addItem, workspace } from "../fixtures.js";
import type { ContractCase, StoreSubject } from "../subject.js";

async function withRows(subject: StoreSubject): Promise<Store> {
	const { store } = subject;
	await store.createStructuredWorkspace(workspace("ws", { name: "Rows" }));
	for (const id of ["one", "two"])
		await store.addStructuredWorkspaceItem("ws", {
			id,
			collectionId: "items",
			bindingId: "item",
			documentId: `doc-${id}`,
			documentName: `Row ${id}`,
			data: { title: id },
		});
	return store;
}

export const itemCases: ContractCase[] = [
	{
		name: "inserts last in the collection at revision 1 and reads one row with its data",
		covers: [
			"addStructuredWorkspaceItem",
			"loadStructuredWorkspaceItem",
			"loadStructuredWorkspaceItemByDocumentName",
			"loadStructuredWorkspaceItemBatch",
		],
		async run(subject) {
			const store = await withRows(subject);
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
			expect(
				await store.loadStructuredWorkspaceItem("ws", "missing"),
			).toBeNull();
			expect(
				await store.loadStructuredWorkspaceItemByDocumentName("Row one"),
			).toMatchObject({ workspaceId: "ws", item: { id: "one" } });
			expect(
				await store.loadStructuredWorkspaceItemByDocumentName("absent"),
			).toBeNull();
			expect(
				(
					await store.loadStructuredWorkspaceItemBatch({
						workspaceId: "ws",
						collectionId: "items",
						limit: 10,
					})
				).rows.map(({ id }) => id),
			).toEqual(["one", "two"]);
		},
	},
	{
		name: "puts at the expected revision, else answers the current row",
		covers: ["putStructuredWorkspaceItem"],
		async run(subject) {
			const store = await withRows(subject);
			expect(
				await store.putStructuredWorkspaceItem("ws", "one", 1, {
					title: "edited",
				}),
			).toMatchObject({
				written: true,
				item: { revision: 2, data: { title: "edited" } },
			});
			expect(
				await store.putStructuredWorkspaceItem("ws", "one", 1, {
					title: "late",
				}),
			).toMatchObject({
				written: false,
				current: { revision: 2, data: { title: "edited" } },
			});
			expect(
				await store.putStructuredWorkspaceItem("ws", "missing", 1, {}),
			).toEqual({ written: false, current: null });
		},
	},
	{
		name: "deletes at the expected revision when given and never gives a sequence twice",
		covers: ["deleteStructuredWorkspaceItem", "addStructuredWorkspaceItem"],
		async run(subject) {
			const store = await withRows(subject);
			const add = (id: string) => addItem(store, "ws", id);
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
			expect(await store.deleteStructuredWorkspaceItem("ws", "three")).toBe(
				true,
			);
			expect(await store.deleteStructuredWorkspaceItem("ws", "two")).toBe(true);
			expect(await store.deleteStructuredWorkspaceItem("ws", "two")).toBe(
				false,
			);
			expect((await add("four")).sequence).toBe(4);
			expect((await store.loadStructuredWorkspace("ws"))?.itemCounts).toEqual({
				items: 1,
			});
		},
	},
	{
		name: "never gives a sequence twice after a refused insert",
		covers: ["addStructuredWorkspaceItem"],
		async run(subject) {
			const store = await withRows(subject);
			await expect(addItem(store, "ws", "one")).rejects.toThrow();
			const next = await addItem(store, "ws", "three");
			expect(next.sequence).toBeGreaterThan(2);
			const sequences = (
				await store.loadStructuredWorkspaceItemBatch({
					workspaceId: "ws",
					collectionId: "items",
					limit: 10,
				})
			).rows.map((row) => row.sequence);
			expect(new Set(sequences).size).toBe(sequences.length);
		},
	},
	{
		name: "keeps an item given at a revision and counts sequences per collection",
		covers: ["addStructuredWorkspaceItem"],
		async run({ store }) {
			await store.createStructuredWorkspace(workspace("ws"));
			const given = await store.addStructuredWorkspaceItem("ws", {
				id: "given",
				collectionId: "a",
				bindingId: "item",
				documentId: "doc-given",
				documentName: "Given",
				data: {},
				revision: 7,
			});
			expect(given).toMatchObject({ sequence: 1, revision: 7, data: {} });
			expect((await addItem(store, "ws", "other", {}, "b")).sequence).toBe(1);
		},
	},
];
