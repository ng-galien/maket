import { createDocument, type Store } from "@maket/store";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	createPostgresStore,
	createScopedPostgresStore,
} from "./postgres-store.js";
import { unfilteredScope } from "./session.js";
import { migratedSchema, newTenant, testPool } from "./test-database.js";

const canvas = {
	format: "A4",
	orientation: "portrait",
	w: 210,
	h: 297,
	bg: "#fff",
};
const schema = { type: "object", properties: { title: { type: "string" } } };
const representation = { version: 1 as const, collections: {} };

/** The same names and identifiers in every tenant; `marker` tells them apart. */
async function seed(store: Store, marker: string): Promise<void> {
	const shared = createDocument({
		id: "doc-shared",
		name: "Shared",
		canvas,
		meta: { teamNotes: marker },
		pages: [{ id: "page-1", name: marker, elements: [] }],
	});
	const owned = createDocument({
		id: "doc-owned",
		name: "Owned",
		canvas,
		meta: {
			locked: true,
			structuredWorkspace: {
				role: "item",
				workspaceId: "ws",
				collectionId: "items",
				itemId: "one",
				bindingId: "item",
			},
		},
	});
	await store.saveDocs([shared, owned]);
	await store.initializeDocumentState("doc-shared", schema, { title: marker });
	await store.saveCharte({ name: "brand", description: marker, tokens: {} });
	await store.saveCollection({
		name: "clients",
		description: marker,
		schema: { $id: "urn:maket:clients", type: "object", title: marker },
		members: [{ id: "m1", position: 0, data: { marker } }],
	});
	await store.saveCollectionCursor({
		documentId: "doc-shared",
		pageId: "page-1",
		collection: "clients",
		mode: "all",
		memberId: marker,
	});
	await store.saveAsset({
		filename: "logo.png",
		title: marker,
		tags: [marker],
	});
	await store.saveAnnotation({
		id: "note-1",
		docName: "Shared",
		text: marker,
		ts: 1,
	});
	await store.createStructuredWorkspace({
		id: "ws",
		name: "Workspace",
		description: marker,
		dataSchema: { type: "object" },
		representationSchema: representation,
	});
	await store.addStructuredWorkspaceItem("ws", {
		id: "one",
		collectionId: "items",
		bindingId: "item",
		documentId: "doc-owned",
		documentName: "Owned",
		data: { title: marker },
	});
	await store.addStructuredWorkspaceItem("ws", {
		id: "two",
		collectionId: "items",
		bindingId: "item",
		documentId: "doc-two",
		documentName: "Shared",
		data: { title: marker },
	});
}

/** Everything a Store holds, as the contract reads it. */
async function snapshot(store: Store) {
	return {
		documents: await Promise.all(
			(await store.listDocumentNames()).map((name) => store.loadOne(name)),
		),
		timestamps: [...(await store.listTimestamps())],
		chartes: await store.loadAllChartes(),
		collections: await store.loadAllCollections(),
		cursors: await store.loadAllCollectionCursors(),
		assets: await store.loadAllAssets(),
		annotations: await store.loadAnnotations(),
		workspaces: await store.loadAllStructuredWorkspaces(),
		items: await store.loadStructuredWorkspaceItemBatch({
			workspaceId: "ws",
			collectionId: "items",
			limit: 100,
		}),
		history: await store.loadDocumentStateHistory("doc-shared"),
		state: await store.loadDocumentState("doc-shared"),
	};
}

type Exercise = [method: keyof Store, run: (store: Store) => Promise<unknown>];

/** Every method of the Store, called on the names the other tenant also has:
 * reads must answer the caller's own marker, writes touch only its rows. */
function exercises(marker: string): Exercise[] {
	const own = (value: unknown) =>
		expect(JSON.stringify(value)).not.toContain('"A"');
	const doc = (name: string, id: string) =>
		createDocument({ id, name, canvas, meta: { teamNotes: marker } });
	return [
		["isEmpty", async (s) => expect(await s.isEmpty()).toBe(false)],
		[
			"loadOne",
			async (s) =>
				expect((await s.loadOne("Shared"))?.meta.teamNotes).toBe(marker),
		],
		[
			"loadById",
			async (s) =>
				expect((await s.loadById("doc-shared"))?.meta.teamNotes).toBe(marker),
		],
		[
			"listTimestamps",
			async (s) =>
				expect([...(await s.listTimestamps()).keys()].sort()).toEqual([
					"Owned",
					"Shared",
				]),
		],
		[
			"listDocumentSummaries",
			async (s) =>
				expect(
					(
						await s.listDocumentSummaries({
							withStructuredWorkspaceDocuments: true,
						})
					).map((entry) => entry.name),
				).toEqual(["Shared"]),
		],
		[
			"listDocumentsByCharte",
			async (s) => expect(await s.listDocumentsByCharte("brand")).toEqual([]),
		],
		[
			"listStructuredWorkspaceDocuments",
			async (s) =>
				expect(
					(await s.listStructuredWorkspaceDocuments("ws")).map(
						(entry) => entry.id,
					),
				).toEqual(["doc-owned"]),
		],
		[
			"loadDocumentReferences",
			async (s) =>
				expect(
					(
						await s.loadDocumentReferences({
							ids: ["doc-shared"],
							names: ["Owned"],
						})
					)
						.map((entry) => entry.name)
						.sort(),
				).toEqual(["Owned", "Shared"]),
		],
		[
			"listPageCollectionBindings",
			async (s) => expect(await s.listPageCollectionBindings()).toEqual([]),
		],
		[
			"locatePage",
			async (s) =>
				expect(await s.locatePage("doc-shared", "page-1")).toEqual({
					documentName: "Shared",
					pageIndex: 0,
					collection: null,
				}),
		],
		["countDocuments", async (s) => expect(await s.countDocuments()).toBe(2)],
		[
			"listDocumentNames",
			async (s) =>
				expect((await s.listDocumentNames()).sort()).toEqual([
					"Owned",
					"Shared",
				]),
		],
		[
			"latestPinnedAt",
			async (s) => expect(await s.latestPinnedAt()).toBeNull(),
		],
		[
			"listDocumentsInCategory",
			async (s) =>
				expect(
					(await s.listDocumentsInCategory("general"))
						.map((entry) => entry.name)
						.sort(),
				).toEqual(["Owned", "Shared"]),
		],
		[
			"setDocumentCategories",
			async (s) => {
				await s.setDocumentCategories([{ name: "Owned", category: "moved" }]);
				expect((await s.loadOne("Owned"))?.category).toBe("moved");
			},
		],
		["loadAllChartes", async (s) => own(await s.loadAllChartes())],
		[
			"loadCharte",
			async (s) =>
				expect((await s.loadCharte("brand"))?.description).toBe(marker),
		],
		["loadAllCollections", async (s) => own(await s.loadAllCollections())],
		[
			"loadCollection",
			async (s) =>
				expect((await s.loadCollection("clients"))?.description).toBe(marker),
		],
		[
			"loadCollectionSchema",
			async (s) =>
				expect(
					(await s.loadCollectionSchema("urn:maket:clients"))?.schema.title,
				).toBe(marker),
		],
		[
			"loadAllCollectionCursors",
			async (s) => own(await s.loadAllCollectionCursors()),
		],
		[
			"loadDocumentState",
			async (s) => own(await s.loadDocumentState("doc-shared")),
		],
		[
			"loadCurrentDocumentState",
			async (s) =>
				expect((await s.loadCurrentDocumentState("doc-shared"))?.data).toEqual({
					title: marker,
				}),
		],
		[
			"loadCurrentDocumentStateRevisionNumber",
			async (s) =>
				expect(
					await s.loadCurrentDocumentStateRevisionNumber("doc-shared"),
				).toBe(1),
		],
		[
			"loadDocumentStateRevision",
			async (s) =>
				expect(
					(await s.loadDocumentStateRevision("doc-shared", 1))?.data,
				).toEqual({ title: marker }),
		],
		[
			"loadDocumentStateHistory",
			async (s) => own(await s.loadDocumentStateHistory("doc-shared")),
		],
		[
			"loadStructuredWorkspace",
			async (s) =>
				expect((await s.loadStructuredWorkspace("ws"))?.description).toBe(
					marker,
				),
		],
		[
			"loadAllStructuredWorkspaces",
			async (s) => own(await s.loadAllStructuredWorkspaces()),
		],
		[
			"loadOpenedStructuredWorkspaceItems",
			async (s) =>
				expect(await s.loadOpenedStructuredWorkspaceItems("ws")).toHaveLength(
					1,
				),
		],
		[
			"loadStructuredWorkspaceItemNameConflicts",
			async (s) =>
				expect(
					(await s.loadStructuredWorkspaceItemNameConflicts("ws")).map(
						(c) => c.item.id,
					),
				).toEqual(["two"]),
		],
		[
			"loadLockedStructuredWorkspaceDocument",
			async (s) =>
				expect(await s.loadLockedStructuredWorkspaceDocument("ws")).toBe(
					"Owned",
				),
		],
		[
			"loadStructuredWorkspaceItem",
			async (s) =>
				expect(
					(await s.loadStructuredWorkspaceItem("ws", "one"))?.data,
				).toEqual({ title: marker }),
		],
		[
			"loadStructuredWorkspaceItemBatch",
			async (s) =>
				own(
					await s.loadStructuredWorkspaceItemBatch({
						workspaceId: "ws",
						collectionId: "items",
						limit: 10,
						text: { value: marker, paths: ["/title"] },
					}),
				),
		],
		[
			"loadStructuredWorkspaceItemByDocumentName",
			async (s) =>
				expect(
					(await s.loadStructuredWorkspaceItemByDocumentName("Owned"))?.item
						.data,
				).toEqual({ title: marker }),
		],
		["loadAllAssets", async (s) => own(await s.loadAllAssets())],
		[
			"loadAsset",
			async (s) => expect((await s.loadAsset("logo.png"))?.title).toBe(marker),
		],
		["loadAnnotations", async (s) => own(await s.loadAnnotations())],
		["saveDoc", (s) => s.saveDoc(doc("Shared", "doc-shared"))],
		["saveDocs", (s) => s.saveDocs([doc("Extra", "doc-extra")])],
		[
			"setDocumentPin",
			(s) => s.setDocumentPin("Shared", "2026-11-15T10:00:00.000Z"),
		],
		["setDocumentActivePage", (s) => s.setDocumentActivePage("Shared", 0)],
		["renameDoc", (s) => s.renameDoc("Extra", "Extra renamed")],
		["deleteDoc", (s) => s.deleteDoc("Extra renamed")],
		[
			"saveCharte",
			(s) =>
				s.saveCharte({ name: "brand", description: `${marker}2`, tokens: {} }),
		],
		[
			"deleteCharte",
			async (s) => expect(await s.deleteCharte("brand")).toBe(true),
		],
		[
			"saveCollection",
			(s) =>
				s.saveCollection({
					name: "clients",
					schema: { type: "object" },
					members: [],
				}),
		],
		[
			"deleteCollection",
			async (s) => expect(await s.deleteCollection("clients")).toBe(true),
		],
		[
			"saveCollectionCursor",
			(s) =>
				s.saveCollectionCursor({
					documentId: "doc-shared",
					pageId: "page-1",
					collection: "clients",
					mode: "rendered",
					memberId: null,
				}),
		],
		[
			"deleteCollectionCursor",
			(s) => s.deleteCollectionCursor("doc-shared", "page-1"),
		],
		[
			"appendDocumentStateRevision",
			async (s) =>
				expect(
					(
						await s.appendDocumentStateRevision("doc-shared", 1, {
							title: marker,
						})
					).revision,
				).toBe(2),
		],
		[
			"replaceDocumentStateSchema",
			async (s) =>
				expect(
					(
						await s.replaceDocumentStateSchema("doc-shared", 2, schema, {
							title: marker,
						})
					).revision,
				).toBe(3),
		],
		[
			"setDocumentStateRetention",
			async (s) =>
				expect(
					(await s.setDocumentStateRetention("doc-shared", 0)).pruned,
				).toBe(2),
		],
		[
			"mirrorDocumentState",
			(s) => s.mirrorDocumentState("doc-shared", 9, schema, { title: marker }),
		],
		[
			"initializeDocumentState",
			async (s) => {
				await s.saveDoc(doc("Fresh", "doc-fresh"));
				await s.initializeDocumentState("doc-fresh", schema, { title: marker });
			},
		],
		[
			"updateStructuredWorkspace",
			async (s) =>
				expect(
					(
						await s.updateStructuredWorkspace(
							"ws",
							1,
							{ type: "object" },
							representation,
						)
					).revision,
				).toBe(2),
		],
		[
			"renameStructuredWorkspace",
			async (s) =>
				expect(
					(
						await s.renameStructuredWorkspace("ws", "Renamed", 2, [
							{ id: "doc-owned", newName: "Owned renamed" },
						])
					).renamedDocuments,
				).toHaveLength(1),
		],
		[
			"addStructuredWorkspaceItem",
			async (s) =>
				expect(
					(
						await s.addStructuredWorkspaceItem("ws", {
							id: "three",
							collectionId: "items",
							bindingId: "item",
							documentId: "doc-three",
							documentName: "Three",
							data: { title: marker },
						})
					).sequence,
				).toBe(3),
		],
		[
			"putStructuredWorkspaceItem",
			async (s) =>
				expect(
					(
						await s.putStructuredWorkspaceItem("ws", "one", 1, {
							title: marker,
						})
					).written,
				).toBe(true),
		],
		[
			"deleteStructuredWorkspaceItem",
			async (s) =>
				expect(await s.deleteStructuredWorkspaceItem("ws", "two")).toBe(true),
		],
		[
			"createStructuredWorkspace",
			(s) =>
				s
					.createStructuredWorkspace({
						id: "ws",
						name: "Workspace again",
						dataSchema: {},
						representationSchema: representation,
					})
					.then(
						() => expect.unreachable(),
						(error) => expect(String(error)).toMatch(/duplicate|unique/i),
					),
		],
		[
			"deleteStructuredWorkspaceCascade",
			async (s) =>
				expect(
					(await s.deleteStructuredWorkspaceCascade("ws")).map((d) => d.id),
				).toEqual(["doc-owned"]),
		],
		[
			"saveAsset",
			(s) => s.saveAsset({ filename: "logo.png", title: `${marker}2` }),
		],
		["saveAssets", (s) => s.saveAssets([{ filename: "other.png" }])],
		[
			"deleteAsset",
			async (s) => expect(await s.deleteAsset("logo.png")).toBe(true),
		],
		[
			"saveAnnotation",
			async (s) =>
				expect(
					await s.saveAnnotation({
						id: "note-1",
						docName: "Shared",
						text: `${marker}2`,
						ts: 2,
					}),
				).toBe("doc-shared"),
		],
		[
			"updateAnnotationText",
			async (s) =>
				expect(await s.updateAnnotationText("note-1", marker, 3)).toBe(true),
		],
		[
			"deleteAnnotations",
			async (s) =>
				expect(await s.deleteAnnotations(["note-1"])).toEqual(["note-1"]),
		],
		[
			"transaction",
			(s) =>
				s.transaction(async () => {
					await s.deleteDoc("Shared");
				}),
		],
	];
}

describe("PostgreSQL tenants on one database", () => {
	const pools: pg.Pool[] = [];
	const appPool = () => {
		const pool = testPool("application");
		pools.push(pool);
		return pool;
	};
	beforeAll(async () => {
		await migratedSchema();
	});
	afterAll(async () => {
		await Promise.all(pools.map((pool) => pool.end()));
	});

	it("keeps every method of the contract inside its tenant, with the same names in both", async () => {
		const [tenantA, tenantB] = [newTenant(), newTenant()];
		const a = await createPostgresStore({ pool: appPool(), tenantId: tenantA });
		const b = await createPostgresStore({ pool: appPool(), tenantId: tenantB });
		const empty = await createPostgresStore({
			pool: appPool(),
			tenantId: newTenant(),
		});
		await seed(a, "A");
		await seed(b, "B");
		const before = await snapshot(a);
		const exercised = new Set<string>(["close"]);
		for (const [method, run] of exercises("B")) {
			await run(b);
			exercised.add(method);
		}
		expect(await snapshot(a)).toEqual(before);
		expect(await empty.isEmpty()).toBe(true);
		expect(await snapshot(empty)).toMatchObject({
			documents: [],
			chartes: [],
			collections: [],
			cursors: [],
			assets: [],
			annotations: [],
			workspaces: [],
			items: { rows: [], total: 0 },
			history: [],
			state: null,
		});
		expect(Object.keys(b).filter((method) => !exercised.has(method))).toEqual(
			[],
		);
		await Promise.all([a, b, empty].map((store) => store.close()));
	});

	it("keeps tenants apart by the database alone when the adapter's filter is removed", async () => {
		const [tenantA, tenantB] = [newTenant(), newTenant()];
		const a = await createPostgresStore({ pool: appPool(), tenantId: tenantA });
		const unfiltered = await createScopedPostgresStore(
			{ pool: appPool(), tenantId: tenantB },
			unfilteredScope,
		);
		await seed(a, "A");
		await seed(unfiltered, "B");
		const before = await snapshot(a);
		for (const [, run] of exercises("B")) await run(unfiltered);
		expect(await snapshot(a)).toEqual(before);
		await Promise.all([a, unfiltered].map((store) => store.close()));
	});

	it("refuses with the database a row of another tenant, an empty tenant and an unset tenant", async () => {
		const [tenantA, tenantB] = [newTenant(), newTenant()];
		const a = await createPostgresStore({ pool: appPool(), tenantId: tenantA });
		await seed(a, "A");
		const client = await appPool().connect();
		const asTenant = async (
			tenant: string | null,
			sql: string,
			values: unknown[] = [],
		) => {
			await client.query("BEGIN");
			try {
				if (tenant !== null)
					await client.query("SELECT set_config('maket.tenant_id', $1, true)", [
						tenant,
					]);
				return await client.query(sql, values);
			} finally {
				await client.query("ROLLBACK");
			}
		};
		try {
			expect(
				(await asTenant(tenantB, "SELECT name FROM maket.documents")).rows,
			).toEqual([]);
			expect(
				(await asTenant(null, "SELECT name FROM maket.documents")).rows,
			).toEqual([]);
			expect(
				(
					await asTenant(
						tenantA,
						"SELECT name FROM maket.documents ORDER BY name",
					)
				).rows,
			).toEqual([{ name: "Owned" }, { name: "Shared" }]);
			expect(
				(
					await asTenant(
						tenantB,
						"UPDATE maket.chartes SET data = '{}' WHERE name = 'brand'",
					)
				).rowCount,
			).toBe(0);
			expect(
				(await asTenant(tenantB, "DELETE FROM maket.assets")).rowCount,
			).toBe(0);
			await expect(
				asTenant(
					tenantB,
					"INSERT INTO maket.chartes (tenant_id, name) VALUES ($1, 'stolen')",
					[tenantA],
				),
			).rejects.toThrow(/row-level security/);
			await expect(
				asTenant(
					null,
					"INSERT INTO maket.chartes (tenant_id, name) VALUES ($1, 'orphan')",
					[tenantA],
				),
			).rejects.toThrow(/row-level security/);
			await expect(
				asTenant(tenantA, "UPDATE maket.chartes SET tenant_id = $1", [tenantB]),
			).rejects.toThrow(/row-level security/);
			await expect(
				asTenant(
					"",
					"INSERT INTO maket.chartes (tenant_id, name) VALUES ('', 'blank')",
				),
			).rejects.toThrow(/check constraint/);
		} finally {
			client.release();
			await a.close();
		}
		expect(
			(
				await (
					await createPostgresStore({ pool: appPool(), tenantId: tenantA })
				).loadAllChartes()
			).map((c) => c.name),
		).toEqual(["brand"]);
	});
});
