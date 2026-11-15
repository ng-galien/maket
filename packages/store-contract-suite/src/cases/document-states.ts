import { expect } from "vitest";
import {
	documentWithState,
	makeDoc,
	secondsFormat,
	stateSchema,
} from "../fixtures.js";
import type { ContractCase } from "../subject.js";

const otherSchema = {
	type: "object",
	properties: { title: { type: "string" }, count: { type: "number" } },
	required: ["title"],
};

// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
// A contract case exercises the Store through its public methods by design.
export const documentStateCases: ContractCase[] = [
	{
		name: "initializes a document state at revision 1 and marks the document",
		covers: [
			"initializeDocumentState",
			"loadDocumentState",
			"loadCurrentDocumentState",
			"loadCurrentDocumentStateRevisionNumber",
		],
		async run({ store }) {
			const doc = makeDoc("stated");
			await store.saveDoc(doc);
			const first = await store.initializeDocumentState(doc.id, stateSchema, {
				title: "first",
			});
			expect(first).toEqual({
				documentId: doc.id,
				revision: 1,
				schema: stateSchema,
				data: { title: "first" },
				createdAt: expect.stringMatching(secondsFormat),
			});
			expect(await store.loadDocumentState(doc.id)).toEqual({
				documentId: doc.id,
				schema: stateSchema,
				createdAt: expect.stringMatching(secondsFormat),
				retention: null,
			});
			expect(await store.loadCurrentDocumentState(doc.id)).toEqual(first);
			expect(await store.loadCurrentDocumentStateRevisionNumber(doc.id)).toBe(
				1,
			);
			expect((await store.loadOne("stated"))?.dataModel).toBe("state");
			expect(await store.loadDocumentState("absent")).toBeNull();
			expect(await store.loadCurrentDocumentState("absent")).toBeNull();
			expect(
				await store.loadCurrentDocumentStateRevisionNumber("absent"),
			).toBeNull();
		},
	},
	{
		name: "appends revisions at the expected revision and refuses a stale one",
		covers: [
			"appendDocumentStateRevision",
			"loadDocumentStateRevision",
			"loadDocumentStateHistory",
		],
		async run({ store }) {
			const doc = await documentWithState(store, "stated");
			const second = await store.appendDocumentStateRevision(doc.id, 1, {
				title: "second",
			});
			expect(second).toMatchObject({ revision: 2, data: { title: "second" } });
			await expect(
				store.appendDocumentStateRevision(doc.id, 1, { title: "late" }),
			).rejects.toMatchObject({
				message: "Document state revision conflict: expected 1, current 2.",
				localized: { key: "msg_state_revision_conflict" },
			});
			expect(await store.loadDocumentStateRevision(doc.id, 1)).toMatchObject({
				data: { title: "first" },
			});
			expect(await store.loadDocumentStateRevision(doc.id, 9)).toBeNull();
			expect(
				(await store.loadDocumentStateHistory(doc.id)).map((r) => r.revision),
			).toEqual([2, 1]);
			await expect(
				store.appendDocumentStateRevision("absent", 1, { title: "x" }),
			).rejects.toThrow('Document state not found for id "absent".');
		},
	},
	{
		name: "replaces the schema with a new revision",
		covers: ["replaceDocumentStateSchema"],
		async run({ store }) {
			const doc = await documentWithState(store, "stated");
			const replaced = await store.replaceDocumentStateSchema(
				doc.id,
				1,
				otherSchema,
				{
					title: "t",
					count: 2,
				},
			);
			expect(replaced).toMatchObject({
				revision: 2,
				schema: otherSchema,
				data: { title: "t", count: 2 },
			});
			expect((await store.loadDocumentState(doc.id))?.schema).toEqual(
				otherSchema,
			);
			expect(
				(await store.loadDocumentStateRevision(doc.id, 1))?.schema,
			).toEqual(stateSchema);
			await expect(
				store.replaceDocumentStateSchema(doc.id, 1, stateSchema, {
					title: "x",
				}),
			).rejects.toThrow(
				"Document state revision conflict: expected 1, current 2.",
			);
		},
	},
	{
		name: "mirrors a source state, creating it or replacing its history",
		covers: ["mirrorDocumentState"],
		async run({ store }) {
			const fresh = makeDoc("mirror");
			await store.saveDoc(fresh);
			expect(
				await store.mirrorDocumentState(fresh.id, 7, stateSchema, {
					title: "m",
				}),
			).toMatchObject({ revision: 7, data: { title: "m" } });
			const doc = await documentWithState(store, "stated");
			await store.appendDocumentStateRevision(doc.id, 1, { title: "second" });
			await store.mirrorDocumentState(doc.id, 4, otherSchema, {
				title: "mirrored",
			});
			expect(
				(await store.loadDocumentStateHistory(doc.id)).map((r) => r.revision),
			).toEqual([4]);
			expect((await store.loadDocumentState(doc.id))?.schema).toEqual(
				otherSchema,
			);
			expect((await store.loadOne("mirror"))?.dataModel).toBe("state");
		},
	},
	{
		name: "keeps the retained revisions and prunes the others",
		covers: ["setDocumentStateRetention", "appendDocumentStateRevision"],
		async run({ store }) {
			const doc = await documentWithState(store, "stated");
			for (let revision = 1; revision < 5; revision++)
				await store.appendDocumentStateRevision(doc.id, revision, {
					title: `r${revision + 1}`,
				});
			const change = await store.setDocumentStateRetention(doc.id, 2);
			expect(change).toEqual({
				state: expect.objectContaining({ documentId: doc.id, retention: 2 }),
				pruned: 2,
			});
			expect(
				(await store.loadDocumentStateHistory(doc.id)).map((r) => r.revision),
			).toEqual([5, 4, 3]);
			await store.appendDocumentStateRevision(doc.id, 5, { title: "r6" });
			expect(
				(await store.loadDocumentStateHistory(doc.id)).map((r) => r.revision),
			).toEqual([6, 5, 4]);
			expect((await store.setDocumentStateRetention(doc.id, null)).pruned).toBe(
				0,
			);
		},
	},
	{
		name: "deletes the state with its document",
		covers: ["deleteDoc", "loadDocumentStateHistory"],
		async run({ store }) {
			const doc = await documentWithState(store, "stated");
			await store.deleteDoc("stated");
			expect(await store.loadDocumentState(doc.id)).toBeNull();
			expect(await store.loadDocumentStateHistory(doc.id)).toEqual([]);
		},
	},
];
