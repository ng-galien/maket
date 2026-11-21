import type { Collection } from "@maket/shared";
import { expect } from "vitest";
import type { ContractCase } from "../subject.js";

const clientSchema = {
	type: "object",
	properties: {
		client_name: { type: "string" },
		budget: { type: "number" },
		active: { type: "boolean" },
	},
	required: ["client_name", "budget", "active"],
	additionalProperties: false,
};

function clients(members: Collection["members"]): Collection {
	return {
		name: "clients",
		description: "Client data",
		schema: clientSchema,
		members,
	};
}

export const collectionCases: ContractCase[] = [
	{
		name: "saves and loads collections with JSON schema and typed rows",
		covers: ["saveCollection", "loadCollection", "loadAllCollections"],
		async run({ store }) {
			await store.saveCollection(
				clients([
					{
						id: "member-1",
						position: 0,
						data: { client_name: "Acme", budget: 1200.5, active: true },
					},
				]),
			);
			const loaded = await store.loadCollection("clients");
			expect(loaded?.schema).toEqual(clientSchema);
			expect(loaded?.members).toEqual([
				{
					id: "member-1",
					position: 0,
					data: { client_name: "Acme", budget: 1200.5, active: true },
				},
			]);
			expect((await store.loadAllCollections()).map((c) => c.name)).toEqual([
				"clients",
			]);
			expect(await store.loadCollection("absent")).toBeNull();
		},
	},
	{
		name: "replaces the members of a collection in position order",
		covers: ["saveCollection", "loadCollection"],
		async run({ store }) {
			const member = (id: string, position: number) => ({
				id,
				position,
				data: { client_name: id, budget: position, active: false },
			});
			await store.saveCollection(clients([member("a", 0), member("b", 1)]));
			await store.saveCollection(clients([member("c", 1), member("b", 0)]));
			expect(
				(await store.loadCollection("clients"))?.members.map((m) => m.id),
			).toEqual(["b", "c"]);
		},
	},
	{
		name: "rejects collection members that do not match the schema",
		covers: ["saveCollection"],
		async run({ store }) {
			await expect(
				store.saveCollection({
					name: "clients",
					schema: {
						type: "object",
						properties: { client_name: { type: "string" } },
						required: ["client_name"],
						additionalProperties: false,
					},
					members: [{ id: "member-1", position: 0, data: { client_name: 42 } }],
				}),
			).rejects.toThrow('Collection member "member-1" does not match schema');
			expect(await store.loadCollection("clients")).toBeNull();
		},
	},
	{
		name: "deleteCollection returns true when a collection existed",
		covers: ["deleteCollection"],
		async run({ store }) {
			await store.saveCollection(
				clients([
					{
						id: "member-1",
						position: 0,
						data: { client_name: "Acme", budget: 1, active: true },
					},
				]),
			);
			expect(await store.deleteCollection("clients")).toBe(true);
			expect(await store.deleteCollection("clients")).toBe(false);
		},
	},
	{
		name: "finds the schema of a collection by its $id, the last saved one when several have it",
		covers: ["loadCollectionSchema"],
		async run({ store }) {
			const people = (name: string, required: string[]): Collection => ({
				name,
				schema: {
					$id: "urn:maket:people",
					type: "object",
					properties: { name: { type: "string" }, city: { type: "string" } },
					required,
				},
				members: [],
			});
			await store.saveCollection({
				name: "plain",
				schema: { type: "object", properties: { name: { type: "string" } } },
				members: [],
			});
			expect(await store.loadCollectionSchema("urn:maket:people")).toBeNull();
			await store.saveCollection(people("a-first", ["name"]));
			expect(await store.loadCollectionSchema("urn:maket:people")).toEqual({
				name: "a-first",
				schema: people("a-first", ["name"]).schema,
			});
			await store.saveCollection(people("b-second", ["name", "city"]));
			expect(await store.loadCollectionSchema("urn:maket:people")).toEqual({
				name: "b-second",
				schema: people("b-second", ["name", "city"]).schema,
			});
			expect(await store.loadCollectionSchema("urn:maket:nobody")).toBeNull();
		},
	},
	{
		name: "checks a collection with the schemas it cites in its library or beside it",
		covers: ["saveCollection", "loadCollectionSchema"],
		async run({ store, peer }) {
			const guests = (data: Record<string, unknown>): Collection => ({
				name: "guests",
				schema: { type: "object", allOf: [{ $ref: "urn:maket:people" }] },
				members: [{ id: "g1", position: 0, data }],
			});
			const people = {
				$id: "urn:maket:people",
				type: "object",
				properties: { name: { type: "string" } },
				required: ["name"],
			};
			await expect(store.saveCollection(guests({}))).rejects.toThrow(
				"can't resolve reference urn:maket:people from id #",
			);
			await store.saveCollection(guests({ name: "Ada" }), {
				citedSchemas: new Map([["urn:maket:people", people]]),
			});
			await store.saveCollection({
				name: "people",
				schema: people,
				members: [],
			});
			const other = await peer();
			await expect(other.saveCollection(guests({}))).rejects.toThrow(
				'Collection member "g1" does not match schema',
			);
			await other.saveCollection(guests({ name: "Zoe" }));
			expect((await store.loadCollection("guests"))?.members[0]?.data).toEqual({
				name: "Zoe",
			});
		},
	},
];
