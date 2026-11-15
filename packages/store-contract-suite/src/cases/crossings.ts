import type { Store } from "@maket/store";
import { expect } from "vitest";
import {
	addItem,
	documentWithState,
	makeDoc,
	stateSchema,
	workspace,
} from "../fixtures.js";
import { type ContractCase, type StoreSubject, signal } from "../subject.js";

const replacedSchema = {
	type: "object",
	properties: { title: { type: "string" }, size: { type: "number" } },
	required: ["title"],
};

/**
 * Cross two calls on two connections: `hold` writes in an open transaction of
 * the Store, the other call is issued from outside it by a peer, and the
 * transaction commits only once that call is observed held by it.
 */
async function cross<T>(
	subject: StoreSubject,
	hold: (holder: Store) => Promise<unknown>,
	call: (waiter: Store) => Promise<T>,
): Promise<PromiseSettledResult<T>> {
	const holder = subject.store;
	const waiter = await subject.peer();
	const opened = signal();
	let issued = false;
	const outside = (async () => {
		await opened.fired;
		const pending = call(waiter);
		issued = true;
		return await pending;
	})();
	await holder.transaction(async () => {
		await hold(holder);
		opened.fire();
		await subject.waitUntilHeld(holder, waiter, () => issued);
	});
	const [settled] = await Promise.allSettled([outside]);
	if (!settled) throw new Error("The crossed call did not settle.");
	return settled;
}

export const crossingCases: ContractCase[] = [
	{
		name: "crossed item inserts take distinct sequences in commit order",
		covers: ["addStructuredWorkspaceItem"],
		async run(subject) {
			const { store } = subject;
			await store.createStructuredWorkspace(workspace("ws"));
			await addItem(store, "ws", "first");
			let held = 0;
			const crossed = await cross(
				subject,
				async (holder) => {
					held = (await addItem(holder, "ws", "held")).sequence;
				},
				(waiter) => addItem(waiter, "ws", "waiting"),
			);
			expect(crossed.status).toBe("fulfilled");
			if (crossed.status !== "fulfilled") return;
			expect(held).toBe(2);
			expect(crossed.value.sequence).toBe(3);
			const peers = await Promise.all([0, 1, 2, 3].map(() => subject.peer()));
			const added = await Promise.all(
				peers.flatMap((peer, index) =>
					[0, 1].map((round) => addItem(peer, "ws", `p${index}-${round}`)),
				),
			);
			const sequences = added.map((item) => item.sequence);
			expect(new Set(sequences).size).toBe(sequences.length);
			expect(Math.min(...sequences)).toBeGreaterThan(3);
		},
	},
	{
		name: "crossed item writes at the same revision write once",
		covers: ["putStructuredWorkspaceItem"],
		async run(subject) {
			const { store } = subject;
			await store.createStructuredWorkspace(workspace("ws"));
			await addItem(store, "ws", "one");
			const crossed = await cross(
				subject,
				(holder) =>
					holder.putStructuredWorkspaceItem("ws", "one", 1, { title: "held" }),
				(waiter) =>
					waiter.putStructuredWorkspaceItem("ws", "one", 1, {
						title: "waiting",
					}),
			);
			expect(crossed).toMatchObject({
				status: "fulfilled",
				value: {
					written: false,
					current: { revision: 2, data: { title: "held" } },
				},
			});
			expect(
				await store.loadStructuredWorkspaceItem("ws", "one"),
			).toMatchObject({
				revision: 2,
				data: { title: "held" },
			});
		},
	},
	{
		name: "crossed state revisions at the same expected revision append once",
		covers: ["appendDocumentStateRevision"],
		async run(subject) {
			const { store } = subject;
			const doc = await documentWithState(store, "stated");
			const crossed = await cross(
				subject,
				(holder) =>
					holder.appendDocumentStateRevision(doc.id, 1, { title: "held" }),
				(waiter) =>
					waiter.appendDocumentStateRevision(doc.id, 1, { title: "waiting" }),
			);
			expect(crossed).toMatchObject({
				status: "rejected",
				reason: {
					message: "Document state revision conflict: expected 1, current 2.",
					localized: { key: "msg_state_revision_conflict" },
				},
			});
			expect(
				(await store.loadDocumentStateHistory(doc.id)).map((revision) => [
					revision.revision,
					revision.data.title,
				]),
			).toEqual([
				[2, "held"],
				[1, "first"],
			]);
		},
	},
	{
		name: "a crossed revision loses against a schema replacement at the same revision",
		covers: ["replaceDocumentStateSchema"],
		async run(subject) {
			const { store } = subject;
			const doc = await documentWithState(store, "stated");
			const crossed = await cross(
				subject,
				(holder) =>
					holder.replaceDocumentStateSchema(doc.id, 1, replacedSchema, {
						title: "held",
						size: 1,
					}),
				(waiter) =>
					waiter.appendDocumentStateRevision(doc.id, 1, { title: "waiting" }),
			);
			expect(crossed).toMatchObject({
				status: "rejected",
				reason: {
					message: "Document state revision conflict: expected 1, current 2.",
				},
			});
			expect(await store.loadCurrentDocumentState(doc.id)).toMatchObject({
				revision: 2,
				schema: replacedSchema,
				data: { title: "held", size: 1 },
			});
			expect(
				(await store.loadDocumentStateRevision(doc.id, 1))?.schema,
			).toEqual(stateSchema);
		},
	},
	{
		name: "a crossed save of an owned document under its old name loses against the rename",
		covers: ["renameStructuredWorkspace", "saveDoc"],
		async run(subject) {
			const { store } = subject;
			await store.createStructuredWorkspace(workspace("ws"));
			const owned = makeDoc("Old row", {
				meta: {
					structuredWorkspace: {
						role: "item",
						workspaceId: "ws",
						collectionId: "items",
						itemId: "one",
						bindingId: "item",
					},
				},
			});
			await store.saveDoc(owned);
			const crossed = await cross(
				subject,
				(holder) =>
					holder.renameStructuredWorkspace("ws", "Renamed", 1, [
						{ id: owned.id, newName: "New row" },
					]),
				(waiter) => waiter.saveDoc(owned),
			);
			expect(crossed.status).toBe("rejected");
			expect(await store.loadOne("Old row")).toBeNull();
			expect(await store.loadOne("New row")).toMatchObject({
				id: owned.id,
				category: "Structured Workspaces/Renamed",
			});
			expect((await store.loadAll()).map((doc) => doc.name)).toEqual([
				"New row",
			]);
		},
	},
];
