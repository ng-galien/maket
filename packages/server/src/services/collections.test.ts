import { createDocument } from "@maket/store";
import { createSQLiteStore } from "@maket/store-sqlite";
import { describe, expect, it, vi } from "vitest";
import { createBus } from "./bus.js";
import { createCollections } from "./collections.js";
import { createDocuments } from "./documents.js";

function makeStoreDeps() {
	const store = createSQLiteStore(":memory:");
	const bus = createBus();
	const documents = createDocuments({ store });
	return {
		store,
		bus,
		documents,
		collections: createCollections({ store, bus, documents }),
	};
}

describe("Collections service", () => {
	const clientSchema = {
		type: "object",
		properties: { client_name: { type: "string" } },
		required: ["client_name"],
		additionalProperties: false,
	};

	it("saves, lists and resolves collections", async () => {
		const { store, collections } = makeStoreDeps();
		await collections.save({
			name: "clients",
			schema: clientSchema,
			members: [{ id: "member_1", position: 0, data: { client_name: "Acme" } }],
		});

		expect(await collections.list()).toEqual([
			expect.objectContaining({
				name: "clients",
				fieldCount: 1,
				memberCount: 1,
			}),
		]);
		expect((await collections.resolve("clients"))?.members).toHaveLength(1);
		await store.close();
	});

	it("creates a collection from a schema", async () => {
		const { store, collections } = makeStoreDeps();

		const collection = await collections.create(
			"clients",
			clientSchema,
			"Clients",
		);

		expect(collection).toEqual({
			name: "clients",
			description: "Clients",
			schema: clientSchema,
			members: [],
		});
		expect(await store.loadCollection("clients")).toEqual(collection);
		await store.close();
	});

	it("validates schema changes against existing rows before applying them", async () => {
		const { store, collections } = makeStoreDeps();
		await collections.save({
			name: "clients",
			schema: clientSchema,
			members: [{ id: "member_1", position: 0, data: { client_name: "Acme" } }],
		});

		const invalidResult = await collections.changeSchema("clients", {
			type: "object",
			properties: { budget: { type: "number" } },
			required: ["budget"],
			additionalProperties: false,
		});

		expect(invalidResult.valid).toBe(false);
		expect(invalidResult.issues).toEqual([
			expect.objectContaining({ code: "invalidMember", memberId: "member_1" }),
		]);
		expect((await store.loadCollection("clients"))?.schema).toEqual(
			clientSchema,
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

		expect(
			(await collections.validateSchema("clients", validSchema)).valid,
		).toBe(true);
		expect((await collections.changeSchema("clients", validSchema)).valid).toBe(
			true,
		);
		expect((await store.loadCollection("clients"))?.schema).toEqual(
			validSchema,
		);
		await store.close();
	});

	it("adds, updates and deletes rows through collection operations", async () => {
		const { store, collections } = makeStoreDeps();
		await collections.create("clients", clientSchema);

		const withRow = await collections.addRow("clients", {
			client_name: "Acme",
		});

		expect(withRow.members).toEqual([
			{ id: "member_1", position: 0, data: { client_name: "Acme" } },
		]);

		const updated = await collections.updateRow("clients", "member_1", {
			client_name: "Globex",
		});

		expect(updated.members[0]?.data).toEqual({ client_name: "Globex" });

		const withoutRow = await collections.deleteRow("clients", "member_1");

		expect(withoutRow.members).toEqual([]);
		expect((await store.loadCollection("clients"))?.members).toEqual([]);
		await store.close();
	});

	it("refuses row changes that do not validate the schema", async () => {
		const { store, collections } = makeStoreDeps();
		await collections.create("clients", clientSchema);

		await expect(
			collections.addRow("clients", { client_name: 42 }),
		).rejects.toThrow('Collection member "member_1" does not match schema');
		expect((await store.loadCollection("clients"))?.members).toEqual([]);
		await store.close();
	});

	it("binds a collection to a document page", async () => {
		const { store, bus, documents, collections } = makeStoreDeps();
		const saved = vi.fn();
		bus.on("document:saved", saved);
		await collections.save({
			name: "clients",
			schema: clientSchema,
			members: [{ id: "member_1", position: 0, data: { client_name: "Acme" } }],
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
		});
		await store.saveDoc(doc);
		await documents.loadAll();

		const updated = await collections.bindPage("poster", 0, "clients");

		expect(updated.pages[0]?.collection).toEqual({ name: "clients" });
		expect((await store.loadOne("poster"))?.pages[0]?.collection).toEqual({
			name: "clients",
		});
		expect(saved).toHaveBeenCalledWith({ docName: "poster" });
		await store.close();
	});

	it("refuses to delete a collection still referenced by a document page", async () => {
		const { store, documents, collections } = makeStoreDeps();
		await collections.save({
			name: "clients",
			schema: clientSchema,
			members: [{ id: "member_1", position: 0, data: { client_name: "Acme" } }],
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
		await store.saveDoc(doc);
		await documents.loadAll();

		await expect(collections.delete("clients")).rejects.toThrow(
			'Collection "clients" is used by poster.',
		);
		expect(await store.loadCollection("clients")).not.toBeNull();
		await store.close();
	});
});
