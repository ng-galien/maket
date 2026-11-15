import { createDocument, searchText, sortText } from "@maket/store";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPostgresStore } from "./postgres-store.js";
import { indexedValue, queryIndex, SORT_LOCALE } from "./query-index.js";
import {
	migratePostgresStore,
	POSTGRES_SCHEMA_VERSION,
	TENANT_TABLES,
} from "./schema.js";
import {
	migratedSchema,
	newTenant,
	type TestDatabase,
	testDatabase,
	testPool,
} from "./test-database.js";

const canvas = {
	format: "A4",
	orientation: "portrait",
	w: 210,
	h: 297,
	bg: "#fff",
};
const pools: pg.Pool[] = [];
function pool(role: keyof TestDatabase["roles"], database?: string): pg.Pool {
	const opened = testPool(role, `maket-${role}`, database);
	pools.push(opened);
	return opened;
}

beforeAll(async () => {
	await migratedSchema();
});
afterAll(async () => {
	await Promise.all(pools.map((opened) => opened.end()));
});

describe("PostgreSQL Store creation", () => {
	it.each([
		["superuser", "is a superuser"],
		["bypass", "bypasses row-level security"],
		["owner", "owns tables of the maket schema"],
		["member", "is a member of the role that owns the maket schema"],
	] as const)("refuses the %s role", async (role, refusal) => {
		await expect(
			createPostgresStore({ pool: pool(role), tenantId: newTenant() }),
		).rejects.toThrow(refusal);
	});

	it("runs as the application role, and refuses an empty tenant", async () => {
		const store = await createPostgresStore({
			pool: pool("application"),
			tenantId: newTenant(),
		});
		expect(await store.isEmpty()).toBe(true);
		await store.close();
		await expect(
			createPostgresStore({ pool: pool("application"), tenantId: "" }),
		).rejects.toThrow(
			"A PostgreSQL Store needs a non-empty tenant identifier.",
		);
	});

	it("puts a non-empty tenant check and a tenant policy on every table", async () => {
		const { rows } = await pool("bootstrap").query<{
			table: string;
			checked: boolean;
			forced: boolean;
			policies: string;
		}>(
			`SELECT c.relname AS table,
         EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conrelid = c.oid AND k.contype = 'c'
           AND pg_get_constraintdef(k.oid) LIKE '%tenant_id <> ''''::text%') AS checked,
         c.relrowsecurity AND c.relforcerowsecurity AS forced,
         (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid) AS policies
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'maket' AND c.relkind = 'r' AND c.relname <> 'schema_version'
       ORDER BY c.relname`,
		);
		expect(rows.map((row) => row.table)).toEqual([...TENANT_TABLES].sort());
		for (const row of rows)
			expect(row, row.table).toMatchObject({
				checked: true,
				forced: true,
				policies: "1",
			});
	});
});

describe("PostgreSQL limits", () => {
	it("refuses the NUL character with an explicit error and writes nothing", async () => {
		const store = await createPostgresStore({
			pool: pool("application"),
			tenantId: newTenant(),
		});
		const nul = "\u0000";
		await expect(
			store.saveDoc(
				createDocument({
					name: "with nul",
					canvas,
					pages: [
						{ id: "p", name: "P", elements: [], html: `<p>a${nul}b</p>` },
					],
				}),
			),
		).rejects.toThrow(
			"PostgreSQL cannot store the NUL character (U+0000); nothing was written.",
		);
		expect(await store.loadOne("with nul")).toBeNull();
		await store.createStructuredWorkspace({
			id: "ws",
			name: "Workspace",
			dataSchema: {},
			representationSchema: { version: 1, collections: {} },
		});
		await expect(
			store.addStructuredWorkspaceItem("ws", {
				id: "one",
				collectionId: "items",
				bindingId: "item",
				documentId: "doc-one",
				documentName: "One",
				data: { title: `a${nul}b` },
			}),
		).rejects.toThrow("PostgreSQL cannot store the NUL character (U+0000)");
		expect(await store.loadStructuredWorkspaceItem("ws", "one")).toBeNull();
		await store.close();
	});
});

describe("PostgreSQL transactions on a shared pool", () => {
	it("keeps the only connection of a pool usable for two tenants after a failed transaction that ran its calls together", async () => {
		const shared = testPool("application", "maket-shared-pool", undefined, 1);
		pools.push(shared);
		const [failing, other] = await Promise.all([
			createPostgresStore({ pool: shared, tenantId: newTenant() }),
			createPostgresStore({ pool: shared, tenantId: newTenant() }),
		]);
		const doc = (name: string, meta?: unknown) =>
			createDocument({
				name,
				canvas,
				...(meta ? { meta: meta as never } : {}),
			});
		const circular: Record<string, unknown> = {};
		circular.self = circular;
		let opened: () => void = () => {};
		const started = new Promise<void>((resolve) => {
			opened = resolve;
		});
		const crossing = (async () => {
			await started;
			return await Promise.all([
				failing.saveDoc(doc("outside")),
				other.transaction(async () => {
					await other.saveDoc(doc("other"));
					return (await other.loadAll()).map((saved) => saved.name);
				}),
			]);
		})();
		await expect(
			failing.transaction(async () => {
				opened();
				await Promise.all([
					failing.saveDoc(doc("a")),
					failing.saveDoc(doc("broken", circular)),
					failing.saveDoc(doc("c")),
					failing.saveDoc(doc("c2")),
				]);
			}),
		).rejects.toThrow();
		const [, otherNames] = await crossing;
		expect(otherNames).toEqual(["other"]);
		expect((await failing.loadAll()).map((saved) => saved.name)).toEqual([
			"outside",
		]);
		expect((await other.loadAll()).map((saved) => saved.name)).toEqual([
			"other",
		]);
		const { rows } = await shared.query<{ state: string }>(
			"SELECT current_setting('maket.tenant_id', true) AS state",
		);
		expect(rows).toEqual([{ state: "" }]);
		await Promise.all([failing.close(), other.close()]);
	});

	it("rolls back a failed nested transaction that ran its calls together before its outer transaction goes on", async () => {
		const shared = testPool("application", "maket-nested-pool", undefined, 1);
		pools.push(shared);
		const store = await createPostgresStore({
			pool: shared,
			tenantId: newTenant(),
		});
		const circular: Record<string, unknown> = {};
		circular.self = circular;
		await store.transaction(async () => {
			await store.saveDoc(createDocument({ name: "outer", canvas }));
			await expect(
				store.transaction(async () => {
					await Promise.all([
						store.saveDoc(createDocument({ name: "a", canvas })),
						store.saveDoc(
							createDocument({
								name: "broken",
								canvas,
								meta: circular as never,
							}),
						),
						store.saveDoc(createDocument({ name: "c", canvas })),
					]);
				}),
			).rejects.toThrow();
			await store.saveDoc(createDocument({ name: "after", canvas }));
		});
		expect((await store.loadAll()).map((saved) => saved.name).sort()).toEqual([
			"after",
			"outer",
		]);
		await store.close();
	});
});

describe("PostgreSQL query index", () => {
	it("stores the folding and the path resolution these values are fixed to", () => {
		const failure =
			"searchText, sortText or the path resolution changed: write a PostgreSQL migration that recomputes query_index for every item.";
		const texts = [
			"Été 10",
			"ÉCOLE",
			"Œuvre",
			"ﬁn",
			"İstanbul",
			"007 Agent",
			"straße",
		];
		expect(
			texts.map((text) => searchText(text)),
			failure,
		).toEqual([
			"ete 10",
			"ecole",
			"œuvre",
			"ﬁn",
			"istanbul",
			"007 agent",
			"straße",
		]);
		expect(
			texts.map((text) => sortText(text, SORT_LOCALE)),
			failure,
		).toEqual([
			"été 00000000000000000010",
			"école",
			"œuvre",
			"ﬁn",
			"i̇stanbul",
			"00000000000000000007 agent",
			"straße",
		]);
		expect(
			queryIndex({ title: "A", "0": "digits", "a/b": [true, { "~": null }] }),
			failure,
		).toEqual({
			"/title": { j: '"A"', t: 1, s: "a", o: "a" },
			"/a~1b": {
				j: '[true,{"~":null}]',
				t: 3,
				s: '[true,{"~":null}]',
				o: '[true,{"~":null}]',
			},
			"/a~1b/0": { j: "true", t: 2, s: "1", n: 1 },
			"/a~1b/1": { j: '{"~":null}', t: 3, s: '{"~":null}', o: '{"~":null}' },
			"/a~1b/1/~0": { j: "null" },
		});
		expect(indexedValue(1e21), failure).toEqual({
			j: "1e+21",
			t: 0,
			s: "1e+21",
			n: 1e21,
		});
	});
});

describe("PostgreSQL schema migration", () => {
	const scratch = "maket_migration";
	beforeAll(async () => {
		const bootstrap = pool("bootstrap");
		await bootstrap.query(`DROP DATABASE IF EXISTS ${scratch}`);
		await bootstrap.query(
			`CREATE DATABASE ${scratch} OWNER ${testDatabase().roles.owner}`,
		);
	});

	it("creates the current model once, refuses a Store before it and a newer schema after", async () => {
		const application = testDatabase().roles.application;
		await expect(
			createPostgresStore({
				pool: pool("application", scratch),
				tenantId: newTenant(),
			}),
		).rejects.toThrow("The PostgreSQL schema is at version none");
		const owner = pool("owner", scratch);
		await migratePostgresStore(owner, { applicationRole: application });
		await migratePostgresStore(owner, { applicationRole: application });
		expect(
			(await owner.query("SELECT version FROM maket.schema_version")).rows,
		).toEqual([{ version: POSTGRES_SCHEMA_VERSION }]);
		const store = await createPostgresStore({
			pool: pool("application", scratch),
			tenantId: newTenant(),
		});
		await store.close();
		await owner.query("UPDATE maket.schema_version SET version = version + 1");
		await expect(
			migratePostgresStore(owner, { applicationRole: application }),
		).rejects.toThrow(
			`PostgreSQL schema v${POSTGRES_SCHEMA_VERSION + 1} is newer than supported v${POSTGRES_SCHEMA_VERSION}.`,
		);
		await expect(
			createPostgresStore({
				pool: pool("application", scratch),
				tenantId: newTenant(),
			}),
		).rejects.toThrow(`this Store needs version ${POSTGRES_SCHEMA_VERSION}`);
	});
});
