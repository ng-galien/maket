import { DatabaseSync } from "node:sqlite";
import { type Collection, createCollectionValidator } from "@maket/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createCollectionRepository } from "./collection-repository.js";
import { initializeSQLiteSchema } from "./schema.js";

const databases: DatabaseSync[] = [];

afterEach(() => {
	for (const db of databases.splice(0)) db.close();
});

/** A library in memory; `started` builds the repository a server builds at
 * its start, with a validator that has compiled nothing yet. */
function library() {
	const db = new DatabaseSync(":memory:");
	databases.push(db);
	db.exec("PRAGMA foreign_keys = ON;");
	initializeSQLiteSchema(db);
	return {
		db,
		started: () => createCollectionRepository(db, createCollectionValidator()),
	};
}

const people = (required: string[]): Collection => ({
	name: "people",
	schema: {
		$id: "urn:maket:people",
		type: "object",
		properties: { name: { type: "string" }, city: { type: "string" } },
		required,
	},
	members: [],
});

const guests = (data: Record<string, unknown>): Collection => ({
	name: "guests",
	schema: { type: "object", allOf: [{ $ref: "urn:maket:people" }] },
	members: [{ id: "g1", position: 0, data }],
});

describe("collections that cite another collection on SQLite", () => {
	it("saves a citing collection first after a start, with the schema its library holds", () => {
		const { started } = library();
		started().saveCollection(people(["name"]));
		const restarted = started();
		restarted.saveCollection(guests({ name: "Ada" }));
		expect(() => restarted.saveCollection(guests({}))).toThrow(
			'Collection member "g1" does not match schema',
		);
		expect(restarted.loadCollection("guests")?.members[0]?.data).toEqual({
			name: "Ada",
		});
	});

	it("follows the cited schema that changed in the library", () => {
		const { started } = library();
		const first = started();
		first.saveCollection(people(["name"]));
		const second = started();
		second.saveCollection(guests({ name: "Ada" }));
		first.saveCollection(people(["name", "city"]));
		expect(() => second.saveCollection(guests({ name: "Ada" }))).toThrow(
			'Collection member "g1" does not match schema',
		);
		second.saveCollection(guests({ name: "Ada", city: "Paris" }));
	});

	it("reads a schema by its $id in the JSON text of the schema column", () => {
		const { db, started } = library();
		started().saveCollection(people(["name"]));
		const stored = db
			.prepare("SELECT typeof(schema) AS kind FROM collections WHERE name = ?")
			.get("people") as { kind: string };
		expect(stored.kind).toBe("text");
		expect(started().loadCollectionSchema("urn:maket:people")).toEqual({
			name: "people",
			schema: people(["name"]).schema,
		});
	});
});
