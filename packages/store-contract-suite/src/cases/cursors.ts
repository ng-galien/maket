// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
// A contract case exercises the Store through its public methods by design.
import { expect } from "vitest";
import { makeDoc } from "../fixtures.js";
import type { ContractCase } from "../subject.js";

export const cursorCases: ContractCase[] = [
	{
		name: "persists page-scoped render state and follows document deletion",
		covers: [
			"loadAllCollectionCursors",
			"saveCollectionCursor",
			"deleteCollectionCursor",
		],
		async run({ store }) {
			const doc = makeDoc("poster", { id: "doc-1" });
			await store.saveDoc(doc);
			await store.saveCollectionCursor({
				documentId: "doc-1",
				pageId: "page-1",
				collection: "clients",
				mode: "all",
				memberId: "member-2",
			});
			expect(await store.loadAllCollectionCursors()).toEqual([
				{
					documentId: "doc-1",
					pageId: "page-1",
					collection: "clients",
					mode: "all",
					memberId: "member-2",
				},
			]);
			await store.saveCollectionCursor({
				documentId: "doc-1",
				pageId: "page-1",
				collection: "clients",
				mode: "rendered",
				memberId: null,
			});
			expect((await store.loadAllCollectionCursors())[0]).toMatchObject({
				mode: "rendered",
				memberId: null,
			});
			await store.saveCollectionCursor({
				documentId: "doc-1",
				pageId: "page-2",
				collection: "clients",
				mode: "template",
				memberId: null,
			});
			await store.deleteCollectionCursor("doc-1", "page-2");
			expect(await store.loadAllCollectionCursors()).toHaveLength(1);
			await store.deleteDoc("poster");
			expect(await store.loadAllCollectionCursors()).toEqual([]);
		},
	},
];
