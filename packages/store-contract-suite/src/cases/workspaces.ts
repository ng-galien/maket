import type { StructuredWorkspaceDataSource } from "@maket/shared";
import { expect } from "vitest";
import {
	addItem,
	makeDoc,
	millisecondsFormat,
	secondsFormat,
	workspace,
} from "../fixtures.js";
import type { ContractCase } from "../subject.js";

const representation = {
	version: 1 as const,
	collections: {
		items: {
			name: "Items",
			collectionTemplateDocumentId: "tpl",
			bindings: { item: { schemaPath: "", detailTemplateDocumentId: "tpl" } },
		} as never,
	},
};

const httpSource = {
	kind: "http",
	baseUrl: "https://example.test",
	collectionId: "items",
	bindingId: "item",
	list: { path: "/items", params: { cursor: "cursor", limit: "limit" } },
} as unknown as StructuredWorkspaceDataSource;

function ownedMeta(workspaceId: string, extra: Record<string, unknown> = {}) {
	return {
		meta: {
			structuredWorkspace: {
				role: "item",
				workspaceId,
				collectionId: "items",
				itemId: "one",
				bindingId: "item",
			},
			...extra,
		} as never,
	};
}

// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
// A contract case exercises the Store through its public methods by design.
export const workspaceCases: ContractCase[] = [
	{
		name: "creates a workspace and loads it by id and by name with its item counts",
		covers: [
			"createStructuredWorkspace",
			"loadStructuredWorkspace",
			"loadAllStructuredWorkspaces",
		],
		async run({ store }) {
			const created = await store.createStructuredWorkspace(
				workspace("ws", {
					description: "Rows",
					representationSchema: representation,
				}),
			);
			expect(created).toEqual({
				id: "ws",
				name: "Workspace ws",
				description: "Rows",
				dataSchema: { type: "object" },
				representationSchema: representation,
				revision: 1,
				itemCounts: { items: 0 },
				createdAt: expect.stringMatching(secondsFormat),
				updatedAt: expect.stringMatching(millisecondsFormat),
			});
			await addItem(store, "ws", "one");
			expect(
				(await store.loadStructuredWorkspace("Workspace ws"))?.itemCounts,
			).toEqual({
				items: 1,
			});
			expect((await store.loadStructuredWorkspace("ws"))?.id).toBe("ws");
			expect(await store.loadStructuredWorkspace("absent")).toBeNull();
			await store.createStructuredWorkspace(
				workspace("remote", { dataSource: httpSource }),
			);
			const all = await store.loadAllStructuredWorkspaces();
			expect(all.map((entry) => entry.id).sort()).toEqual(["remote", "ws"]);
			expect(all.find((entry) => entry.id === "remote")).toMatchObject({
				dataSource: httpSource,
				itemCounts: {},
			});
		},
	},
	{
		name: "updates a workspace at its expected revision only",
		covers: ["updateStructuredWorkspace"],
		async run({ store }) {
			await store.createStructuredWorkspace(workspace("ws"));
			const updated = await store.updateStructuredWorkspace(
				"ws",
				1,
				{ type: "object", title: "v2" },
				representation,
				{ kind: "local" },
			);
			expect(updated).toMatchObject({
				revision: 2,
				dataSchema: { type: "object", title: "v2" },
				dataSource: { kind: "local" },
			});
			const kept = await store.updateStructuredWorkspace(
				"Workspace ws",
				2,
				{ type: "object" },
				representation,
			);
			expect(kept.dataSource).toEqual({ kind: "local" });
			await expect(
				store.updateStructuredWorkspace("ws", 1, {}, representation),
			).rejects.toThrow(
				"Structured Workspace revision conflict: expected 1, current 3.",
			);
			await expect(
				store.updateStructuredWorkspace("absent", 1, {}, representation),
			).rejects.toThrow('Structured Workspace "absent" not found.');
		},
	},
	{
		name: "renames a workspace with its documents and moves their category",
		covers: ["renameStructuredWorkspace"],
		async run({ store }) {
			await store.createStructuredWorkspace(workspace("ws"));
			const owned = makeDoc("Old row", ownedMeta("ws"));
			await store.saveDoc(owned);
			const result = await store.renameStructuredWorkspace("ws", "Renamed", 1, [
				{ id: owned.id, newName: "New row" },
			]);
			expect(result.workspace).toMatchObject({ name: "Renamed", revision: 2 });
			expect(result.renamedDocuments).toEqual([
				{ id: owned.id, oldName: "Old row", newName: "New row" },
			]);
			expect(await store.loadOne("Old row")).toBeNull();
			expect(await store.loadOne("New row")).toMatchObject({
				id: owned.id,
				category: "Structured Workspaces/Renamed",
			});
			await expect(
				store.renameStructuredWorkspace("ws", "Again", 1, []),
			).rejects.toThrow(
				"Structured Workspace revision conflict: expected 1, current 2.",
			);
		},
	},
	{
		name: "refuses a rename onto a taken document name and changes nothing",
		covers: ["renameStructuredWorkspace"],
		async run({ store }) {
			await store.createStructuredWorkspace(workspace("ws"));
			const owned = makeDoc("Old row", ownedMeta("ws"));
			await store.saveDocs([owned, makeDoc("Taken")]);
			await expect(
				store.renameStructuredWorkspace("ws", "Renamed", 1, [
					{ id: owned.id, newName: "Taken" },
				]),
			).rejects.toThrow('Document "Taken" already exists.');
			expect((await store.loadStructuredWorkspace("ws"))?.name).toBe(
				"Workspace ws",
			);
			expect((await store.loadOne("Old row"))?.id).toBe(owned.id);
		},
	},
	{
		name: "deletes a workspace with its owned documents and items",
		covers: ["deleteStructuredWorkspaceCascade"],
		async run({ store }) {
			await store.createStructuredWorkspace(workspace("ws"));
			await addItem(store, "ws", "one");
			const owned = makeDoc("Row", ownedMeta("ws"));
			await store.saveDocs([owned, makeDoc("Other")]);
			expect(await store.deleteStructuredWorkspaceCascade("ws")).toEqual([
				{ id: owned.id, name: "Row" },
			]);
			expect(await store.loadStructuredWorkspace("ws")).toBeNull();
			expect(await store.loadStructuredWorkspaceItem("ws", "one")).toBeNull();
			expect((await store.loadAll()).map((doc) => doc.name)).toEqual(["Other"]);
		},
	},
	{
		name: "lists the opened items, the name conflicts and a locked owned document",
		covers: [
			"loadOpenedStructuredWorkspaceItems",
			"loadStructuredWorkspaceItemNameConflicts",
			"loadLockedStructuredWorkspaceDocument",
		],
		async run({ store }) {
			await store.createStructuredWorkspace(workspace("ws"));
			const one = await addItem(store, "ws", "one");
			const two = await addItem(store, "ws", "two");
			await store.saveDoc(
				makeDoc(one.documentName, {
					id: one.documentId,
					pinnedAt: "2026-11-15T10:00:00.000Z",
					...ownedMeta("ws", { locked: true }),
				}),
			);
			await store.saveDoc(makeDoc(two.documentName, { id: "squatter" }));
			expect(await store.loadOpenedStructuredWorkspaceItems("ws")).toEqual([
				{
					id: "one",
					sequence: 1,
					collectionId: "items",
					bindingId: "item",
					documentId: one.documentId,
					documentName: one.documentName,
					pinnedAt: "2026-11-15T10:00:00.000Z",
					locked: true,
					owner: { workspaceId: "ws", itemId: "one" },
				},
			]);
			expect(
				await store.loadStructuredWorkspaceItemNameConflicts("ws"),
			).toEqual([
				{
					item: {
						id: "two",
						sequence: 2,
						collectionId: "items",
						bindingId: "item",
						documentId: two.documentId,
						documentName: two.documentName,
					},
					holder: two.documentName,
				},
			]);
			expect(await store.loadLockedStructuredWorkspaceDocument("ws")).toBe(
				one.documentName,
			);
			expect(
				await store.loadLockedStructuredWorkspaceDocument("absent"),
			).toBeNull();
		},
	},
	{
		name: "lists the item documents of an HTTP workspace as opened items",
		covers: ["loadOpenedStructuredWorkspaceItems"],
		async run({ store }) {
			await store.createStructuredWorkspace(
				workspace("remote", { dataSource: httpSource }),
			);
			const doc = makeDoc("Remote row", ownedMeta("remote"));
			await store.saveDoc(doc);
			expect(await store.loadOpenedStructuredWorkspaceItems("remote")).toEqual([
				{
					id: "one",
					sequence: 0,
					collectionId: "items",
					bindingId: "item",
					documentId: doc.id,
					documentName: "Remote row",
					pinnedAt: null,
					locked: false,
					owner: { workspaceId: "remote", itemId: "one" },
				},
			]);
		},
	},
];
