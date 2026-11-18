import { constants, DatabaseSync } from "node:sqlite";
import { createDocument } from "@maket/store";
import { describe, expect, it } from "vitest";
import { createDocumentReferenceAccess } from "./document-reference-reader.js";
import {
	createDocumentRepository,
	createDocumentSummaryReader,
} from "./document-repository.js";
import { initializeSQLiteSchema } from "./schema.js";

const PAGE_CONTENT = new Set(["html", "elements"]);

/** Refuse, on `db`, every statement that names the content of a page. */
function refusePageContent(db: DatabaseSync): void {
	if (typeof db.setAuthorizer !== "function")
		throw new Error(
			"This proof needs DatabaseSync.setAuthorizer, which this version of Node lacks; run it on the Node version of the CI.",
		);
	db.setAuthorizer((action, table, column) =>
		action === constants.SQLITE_READ &&
		table === "pages" &&
		column !== null &&
		PAGE_CONTENT.has(column)
			? constants.SQLITE_DENY
			: constants.SQLITE_OK,
	);
}

describe("SQLite document summaries", () => {
	it("read neither the html nor the elements of any page", () => {
		const db = new DatabaseSync(":memory:");
		db.exec("PRAGMA foreign_keys = ON;");
		initializeSQLiteSchema(db);
		createDocumentRepository(db).saveDoc(
			createDocument({
				name: "poster",
				canvas: {
					format: "A4",
					orientation: "portrait",
					w: 210,
					h: 297,
					bg: "#fff",
				},
				pages: [
					{ id: "p1", elements: [{ id: "e" }], html: "<p>one</p>" },
					{
						id: "p2",
						elements: [],
						html: "<p>two</p>",
						collection: { name: "clients" },
					},
				],
			}),
		);
		refusePageContent(db);
		const summaries = createDocumentSummaryReader(db)();
		expect(summaries.map((entry) => [entry.name, entry.pageCount])).toEqual([
			["poster", 2],
		]);
		expect(() => createDocumentRepository(db)).toThrow(
			/access to pages\.(html|elements) is prohibited/,
		);
		db.close();
	});

	it("read across documents and write categories without the html nor the elements of any page", () => {
		const db = new DatabaseSync(":memory:");
		db.exec("PRAGMA foreign_keys = ON;");
		initializeSQLiteSchema(db);
		createDocumentRepository(db).saveDoc(
			createDocument({
				id: "doc-poster",
				name: "poster",
				category: "reports",
				canvas: {
					format: "A4",
					orientation: "portrait",
					w: 210,
					h: 297,
					bg: "#fff",
				},
				meta: {
					charte: "brand",
					structuredWorkspace: {
						role: "collection",
						workspaceId: "ws",
						collectionId: "items",
					},
				},
				pinnedAt: "2026-11-18T08:00:00.000Z",
				pages: [
					{ id: "p1", elements: [{ id: "e" }], html: "<p>one</p>" },
					{
						id: "p2",
						elements: [],
						html: "<p>two</p>",
						collection: { name: "clients" },
					},
				],
			}),
		);
		refusePageContent(db);
		const access = createDocumentReferenceAccess(db);
		expect(access.listDocumentsByCharte("brand").map((d) => d.name)).toEqual([
			"poster",
		]);
		expect(
			access.listStructuredWorkspaceDocuments("ws", { role: "collection" }),
		).toHaveLength(1);
		expect(access.loadDocumentReferences({ ids: ["doc-poster"] })).toHaveLength(
			1,
		);
		expect(access.listPageCollectionBindings()).toEqual([
			{
				documentId: "doc-poster",
				documentName: "poster",
				pageIndex: 1,
				pageId: "p2",
				collection: "clients",
			},
		]);
		expect(access.locatePage("doc-poster", "p2")?.pageIndex).toBe(1);
		expect(access.countDocuments({ withoutItemDocuments: true })).toBe(1);
		expect(access.listDocumentNames()).toEqual(["poster"]);
		expect(access.latestPinnedAt()).toBe("2026-11-18T08:00:00.000Z");
		expect(access.listDocumentsInCategory("reports")).toHaveLength(1);
		access.setDocumentCategories([{ name: "poster", category: "archive" }]);
		expect(access.listDocumentsInCategory("archive")).toHaveLength(1);
		db.close();
	});
});
