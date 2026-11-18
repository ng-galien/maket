import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDocument } from "@maket/store";
import { createSQLiteStore } from "@maket/store-sqlite";
import { describe, expect, it, vi } from "vitest";
import { decodeBundle, encodeBundleV1 } from "../lib/maket-format.js";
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
