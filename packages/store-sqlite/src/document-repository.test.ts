import { constants, DatabaseSync } from "node:sqlite";
import { createDocument } from "@maket/store";
import { describe, expect, it } from "vitest";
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
});
