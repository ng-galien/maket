import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Collection } from "@maket/shared";
import { createDocument } from "@maket/store";
import { createSQLiteStore } from "@maket/store-sqlite";
import { describe, expect, it, vi } from "vitest";
import {
	decodeBundle,
	encodeBundleV1,
	encodeBundleV2,
} from "../lib/maket-format.js";
import {
	createBundleImportService,
	normalizedPinnedAt,
} from "./bundle-import.js";
import { createBus } from "./bus.js";
import { createDocumentStates } from "./document-states.js";
import { createDocuments } from "./documents.js";

describe("bundle import — pin timestamps", () => {
	it("stores a bundled pin in ISO 8601 UTC whatever its format", () => {
		expect(normalizedPinnedAt("Sat, 10 Oct 2026 18:00:00 GMT")).toBe(
			"2026-10-10T18:00:00.000Z",
		);
		expect(normalizedPinnedAt("2026-10-10T20:30:00+02:00")).toBe(
			"2026-10-10T18:30:00.000Z",
		);
		expect(normalizedPinnedAt("2026-10-10T18:00:00.000Z")).toBe(
			"2026-10-10T18:00:00.000Z",
		);
	});

	it("keeps an absent or unreadable pin unpinned", () => {
		expect(normalizedPinnedAt(undefined)).toBeNull();
		expect(normalizedPinnedAt(null)).toBeNull();
		expect(normalizedPinnedAt("")).toBeNull();
		expect(normalizedPinnedAt("not a date")).toBeNull();
	});
});

describe("bundle import — a failed import", () => {
	it("leaves the Store and the documents the service gives as they were before the import", async () => {
		const store = createSQLiteStore(":memory:");
		const bus = createBus();
		const documents = createDocuments({ store });
		const assetsDir = mkdtempSync(join(tmpdir(), "maket-import-"));
		const canvas = {
			format: "A4",
			orientation: "portrait",
			w: 210,
			h: 297,
			bg: "#fff",
		};
		const existing = createDocument({ name: "existing", canvas });
		await documents.create(existing);
		const before = {
			names: await store.listDocumentNames(),
			existing: await store.loadOne("existing"),
		};
		const bundle = await decodeBundle(
			encodeBundleV1(
				[
					createDocument({ name: "existing", canvas }),
					createDocument({ name: "fresh", canvas }),
				],
				[{ name: "brand", tokens: {} } as never],
			),
		);
		vi.spyOn(store, "saveCharte").mockImplementation(async () => {
			throw new Error("charte write failed");
		});
		const imports = createBundleImportService({
			documents,
			documentStates: createDocumentStates({ store, documents, bus }),
			store,
			bus,
			config: { ASSETS_DIR: assetsDir } as never,
		});
		await expect(imports.restore(bundle)).rejects.toThrow(
			"charte write failed",
		);
		expect(await store.listDocumentNames()).toEqual(before.names);
		expect(await store.loadOne("existing")).toEqual(before.existing);
		for (const name of ["fresh", "existing (imported)"]) {
			expect(await documents.resolveOrLoad(name)).toBeNull();
			expect(await documents.resolveOrLoad(name)).toBeNull();
		}
		expect(await documents.resolveOrLoad("existing")).toBe(existing);
		rmSync(assetsDir, { recursive: true, force: true });
		await store.close();
	});
});

describe("bundle import — collections that cite one another", () => {
	const people = (required: string[] = ["name"]) => ({
		name: "people",
		schema: {
			$id: "urn:maket:people",
			type: "object",
			properties: { name: { type: "string" }, city: { type: "string" } },
			required,
			allOf: [{ $ref: "urn:maket:places" }],
		},
		members: [{ id: "p1", position: 0, data: { name: "Ada" } }],
	});
	const places = {
		name: "places",
		schema: {
			$id: "urn:maket:places",
			type: "object",
			properties: {
				name: { type: "string" },
				near: { $ref: "urn:maket:people" },
			},
		},
		members: [{ id: "l1", position: 0, data: { name: "Paris" } }],
	};
	const guests: Collection = {
		name: "guests",
		schema: { type: "object", allOf: [{ $ref: "urn:maket:people" }] },
		members: [{ id: "g1", position: 0, data: { name: "Zoe" } }],
	};

	/** Import `collections` into a library just started on a database where
	 * `seed` was saved before. */
	async function imported(collections: Collection[], seed: Collection[] = []) {
		const dir = mkdtempSync(join(tmpdir(), "maket-import-"));
		const path = join(dir, "documents.db");
		const before = createSQLiteStore(path);
		for (const collection of seed)
			await before.saveCollection(collection, {
				citedSchemas: new Map(
					seed.map((other) => [String(other.schema.$id), other.schema]),
				),
			});
		await before.close();
		const store = createSQLiteStore(path);
		const bus = createBus();
		const documents = createDocuments({ store });
		try {
			const bundle = await decodeBundle(
				await encodeBundleV2([], [], collections, []),
			);
			return await createBundleImportService({
				documents,
				documentStates: createDocumentStates({ store, documents, bus }),
				store,
				bus,
				config: { ASSETS_DIR: join(dir, "assets") } as never,
			}).restore(bundle);
		} finally {
			await store.close();
			rmSync(dir, { recursive: true, force: true });
		}
	}

	it("adds a citing collection placed before the ones it cites, through a cycle", async () => {
		const result = await imported([guests, people(), places]);
		expect(result.collectionsAdded).toEqual(["guests", "people", "places"]);
	});

	it("adds a citing collection whose cited collections the library already holds", async () => {
		const result = await imported(
			[guests, people(["name", "city"])],
			[people(), places],
		);
		expect(result.collectionsAdded).toEqual(["guests"]);
		expect(result.collectionsSkipped).toEqual(["people"]);
	});

	it("refuses a citing collection whose cited collection is neither in the bundle nor in the library", async () => {
		await expect(imported([guests])).rejects.toThrow(
			'Could not import collection "guests": can\'t resolve reference urn:maket:people from id #',
		);
	});
});
