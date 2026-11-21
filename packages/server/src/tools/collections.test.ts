import { createDocument } from "@maket/store";
import { createSQLiteStore } from "@maket/store-sqlite";
import { describe, expect, it } from "vitest";
import { createBus } from "../services/bus.js";
import { createCollectionCursors } from "../services/collection-cursor.js";
import { createCollectionRenderer } from "../services/collection-renderer.js";
import { createCollections } from "../services/collections.js";
import { createDocuments } from "../services/documents.js";
import { collectionsPack, createMaketCollectionTool } from "./collections.js";

const NO_EXTRA = {} as any;

const clientSchema = {
	type: "object",
	properties: { client_name: { type: "string" } },
	required: ["client_name"],
	additionalProperties: false,
};

async function fixture() {
	const store = createSQLiteStore(":memory:");
	const bus = createBus();
	const documents = createDocuments({ store });
	const collections = createCollections({ store, bus, documents });
	const collectionCursors = createCollectionCursors({
		bus,
		documents,
		store,
	});
	return {
		store,
		documents,
		collections,
		collectionCursors,
		tool: createMaketCollectionTool({ collections, collectionCursors }),
		cleanup: async () => await store.close(),
	};
}

function body(
	res: Awaited<
		ReturnType<ReturnType<typeof createMaketCollectionTool>["handler"]>
	>,
) {
	return (res.content[0] as any).text as string;
}

describe("collectionsPack", () => {
	it("declares its tool and collection service dependency", () => {
		expect(collectionsPack.declaresTools).toEqual(["maket_collection"]);
		expect(collectionsPack.requires).toEqual([
			"collections",
			"collectionCursors",
		]);
	});
});

describe("maket_collection", () => {
	it("creates a collection and edits rows through business actions", async () => {
		const { store, tool, cleanup } = await fixture();

		const createRes = await tool.handler(
			{ action: "create", name: "clients", schema: clientSchema },
			NO_EXTRA,
		);
		expect(body(createRes)).toMatch(/created/);

		const addRes = await tool.handler(
			{
				action: "add_row",
				name: "clients",
				data: { client_name: "Acme" },
			},
			NO_EXTRA,
		);
		expect(body(addRes)).toMatch(/member_1/);

		await tool.handler(
			{
				action: "update_row",
				name: "clients",
				row: "member_1",
				data: { client_name: "Globex" },
			},
			NO_EXTRA,
		);
		expect((await store.loadCollection("clients"))?.members[0]?.data).toEqual({
			client_name: "Globex",
		});

		await tool.handler(
			{ action: "delete_row", name: "clients", row: "member_1" },
			NO_EXTRA,
		);
		expect((await store.loadCollection("clients"))?.members).toEqual([]);
		await cleanup();
	});

	it("checks a schema change of a citing collection with the schemas its library holds", async () => {
		const { store, collections, tool, cleanup } = await fixture();
		const people = {
			$id: "urn:maket:people",
			type: "object",
			properties: { name: { type: "string" } },
			required: ["name"],
		};
		await tool.handler(
			{ action: "create", name: "people", schema: people },
			NO_EXTRA,
		);
		const citing = (extra: Record<string, unknown>) => ({
			type: "object",
			properties: { name: { type: "string" }, city: { type: "string" } },
			allOf: [{ $ref: "urn:maket:people" }],
			...extra,
		});
		await tool.handler(
			{ action: "create", name: "guests", schema: citing({}) },
			NO_EXTRA,
		);
		await tool.handler(
			{ action: "add_row", name: "guests", data: { name: "Ada" } },
			NO_EXTRA,
		);
		const changed = await tool.handler(
			{
				action: "change_schema",
				name: "guests",
				schema: citing({ title: "Invités" }),
			},
			NO_EXTRA,
		);
		expect(changed.isError, body(changed)).not.toBe(true);
		expect((await store.loadCollection("guests"))?.schema.title).toBe(
			"Invités",
		);
		const refused = await collections.validateSchema(
			"guests",
			citing({ required: ["city"] }),
		);
		expect(refused.valid).toBe(false);
		await cleanup();
	});

	it("refuses a collection citing an $id its library does not hold, with the text of the refusal", async () => {
		const { store, tool, cleanup } = await fixture();
		const created = await tool.handler(
			{
				action: "create",
				name: "guests",
				schema: { type: "object", allOf: [{ $ref: "urn:maket:nobody" }] },
			},
			NO_EXTRA,
		);
		expect(created.isError).toBe(true);
		expect(body(created)).toContain(
			"can't resolve reference urn:maket:nobody from id #",
		);
		expect(await store.loadCollection("guests")).toBeNull();
		await cleanup();
	});

	it("renders a page of a citing collection with a validator that compiled nothing", async () => {
		const { store, collections, cleanup } = await fixture();
		const restarted = createCollections({
			store,
			bus: createBus(),
			documents: createDocuments({ store }),
		});
		await store.saveCollection({
			name: "people",
			schema: {
				$id: "urn:maket:people",
				type: "object",
				properties: { name: { type: "string" } },
				required: ["name"],
			},
			members: [],
		});
		await collections.save({
			name: "guests",
			schema: {
				type: "object",
				properties: { name: { type: "string" } },
				allOf: [{ $ref: "urn:maket:people" }],
			},
			members: [{ id: "g1", position: 0, data: { name: "Ada" } }],
		});
		const doc = createDocument({
			name: "Fiche",
			canvas: {
				format: "A4",
				orientation: "portrait",
				w: 210,
				h: 297,
				bg: "#fff",
			},
			pages: [
				{
					name: "Fiche",
					elements: [],
					html: "<main>{{ name }}</main>",
					collection: { name: "guests" },
				},
			],
		});
		const rendered = await createCollectionRenderer({
			collections: restarted,
		}).render(doc);
		expect(rendered.pages.map((page) => page.html)).toEqual([
			"<main>Ada</main>",
		]);
		await cleanup();
	});

	it("keeps adding rows to a collection whose schema has an $id, and applies a changed schema of the same $id", async () => {
		const { store, tool, cleanup } = await fixture();
		const schema = (required: string[]) => ({
			$id: "urn:maket:clients",
			type: "object",
			properties: {
				client_name: { type: "string" },
				city: { type: "string" },
			},
			required,
		});
		const created = await tool.handler(
			{ action: "create", name: "clients", schema: schema(["client_name"]) },
			NO_EXTRA,
		);
		expect(created.isError, body(created)).not.toBe(true);
		for (const client_name of ["Acme", "Globex"]) {
			const added = await tool.handler(
				{ action: "add_row", name: "clients", data: { client_name } },
				NO_EXTRA,
			);
			expect(added.isError, body(added)).not.toBe(true);
		}
		const refused = await tool.handler(
			{
				action: "change_schema",
				name: "clients",
				schema: schema(["client_name", "city"]),
			},
			NO_EXTRA,
		);
		expect(refused.isError).toBe(true);
		expect(body(refused)).not.toMatch(/already exists/);
		const added = await tool.handler(
			{ action: "add_row", name: "clients", data: { client_name: "Initech" } },
			NO_EXTRA,
		);
		expect(added.isError, body(added)).not.toBe(true);
		expect((await store.loadCollection("clients"))?.members).toHaveLength(3);
		await cleanup();
	});

	it("returns schema validation errors without applying the schema", async () => {
		const { store, tool, cleanup } = await fixture();
		await tool.handler(
			{ action: "create", name: "clients", schema: clientSchema },
			NO_EXTRA,
		);
		await tool.handler(
			{
				action: "add_row",
				name: "clients",
				data: { client_name: "Acme" },
			},
			NO_EXTRA,
		);

		const res = await tool.handler(
			{
				action: "change_schema",
				name: "clients",
				schema: {
					type: "object",
					properties: { budget: { type: "number" } },
					required: ["budget"],
					additionalProperties: false,
				},
			},
			NO_EXTRA,
		);

		expect(res.isError).toBe(true);
		expect(body(res)).toMatch(/Schema rejected/);
		expect((await store.loadCollection("clients"))?.schema).toEqual(
			clientSchema,
		);
		await cleanup();
	});

	it("checks schemas without saving them", async () => {
		const { store, tool, cleanup } = await fixture();
		await tool.handler(
			{ action: "create", name: "clients", schema: clientSchema },
			NO_EXTRA,
		);

		const validSchema = {
			type: "object",
			properties: {
				client_name: { type: "string" },
				budget: { type: "number" },
			},
			required: ["client_name"],
			additionalProperties: true,
		};

		const res = await tool.handler(
			{
				action: "validate_schema",
				name: "clients",
				schema: validSchema,
			},
			NO_EXTRA,
		);

		expect(body(res)).toMatch(/validates existing rows/);
		expect((await store.loadCollection("clients"))?.schema).toEqual(
			clientSchema,
		);
		await cleanup();
	});
});

describe("maket_collection — action=cursor", () => {
	async function boundFixture() {
		const f = await fixture();
		await f.collections.save({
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
			],
		});
		await f.store.saveDoc(doc);
		return f;
	}

	it("reads the default cursor of a bound page", async () => {
		const { tool, cleanup } = await boundFixture();
		const res = await tool.handler(
			{ action: "cursor", doc: "poster", page: 1 },
			NO_EXTRA,
		);
		expect(res.isError).toBeUndefined();
		expect(body(res)).toMatch(/mode rendered/);
		expect(body(res)).toMatch(/row 1\/2/);
		await cleanup();
	});

	it("moves mode and row, accepting a 1-based row number", async () => {
		const { tool, collectionCursors, cleanup } = await boundFixture();
		const res = await tool.handler(
			{ action: "cursor", doc: "poster", page: 1, mode: "rendered", row: "2" },
			NO_EXTRA,
		);
		expect(res.isError).toBeUndefined();
		expect(body(res)).toMatch(/mode rendered/);
		expect(body(res)).toMatch(/row 2\/2/);
		expect(body(res)).toMatch(/Globex/);
		expect(await collectionCursors.resolve("poster", 0)).toEqual(
			expect.objectContaining({ mode: "rendered", memberId: "member_2" }),
		);
		await cleanup();
	});

	it("accepts a member id as row and rejects unknown rows", async () => {
		const { tool, cleanup } = await boundFixture();
		const byId = await tool.handler(
			{ action: "cursor", doc: "poster", page: 1, row: "member_2" },
			NO_EXTRA,
		);
		expect(byId.isError).toBeUndefined();

		const unknown = await tool.handler(
			{ action: "cursor", doc: "poster", page: 1, row: "ghost" },
			NO_EXTRA,
		);
		expect(unknown.isError).toBe(true);
		expect(body(unknown)).toMatch(/"ghost" not found/);
		await cleanup();
	});

	it("reports unbound pages with a bind hint", async () => {
		const { tool, store, cleanup } = await boundFixture();
		const doc = createDocument({
			name: "plain",
			canvas: {
				format: "A4",
				orientation: "portrait",
				w: 210,
				h: 297,
				bg: "#fff",
			},
		});
		await store.saveDoc(doc);
		const res = await tool.handler(
			{ action: "cursor", doc: "plain", page: 1 },
			NO_EXTRA,
		);
		expect(body(res)).toMatch(/has no data source/);
		await cleanup();
	});
});
