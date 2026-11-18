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

/**
 * A view of `db` whose statements are prepared at their first run, so that
 * the authorizer judges the statements of one method only, when it runs.
 */
function preparedAtFirstRun(db: DatabaseSync): DatabaseSync {
	const lazy = (sql: string) => {
		let statement: ReturnType<DatabaseSync["prepare"]> | null = null;
		const prepared = () => {
			statement ??= db.prepare(sql);
			return statement;
		};
		return {
			all: (...args: never[]) => prepared().all(...args),
			get: (...args: never[]) => prepared().get(...args),
			run: (...args: never[]) => prepared().run(...args),
		};
	};
	return new Proxy(db, {
		get(target, property) {
			if (property === "prepare") return lazy;
			const value = Reflect.get(target, property);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
}

function populatedDatabase(): DatabaseSync {
	const db = new DatabaseSync(":memory:");
	db.exec("PRAGMA foreign_keys = ON;");
	initializeSQLiteSchema(db);
	const repository = createDocumentRepository(db);
	const canvas = {
		format: "A4",
		orientation: "portrait",
		w: 210,
		h: 297,
		bg: "#fff",
	};
	repository.saveDoc(
		createDocument({
			id: "doc-poster",
			name: "poster",
			category: "reports",
			canvas,
			meta: {
				charte: "brand",
				locked: true,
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
	repository.saveDoc(
		createDocument({
			id: "doc-row",
			name: "row",
			category: "reports/rows",
			canvas,
			meta: {
				charte: "brand",
				structuredWorkspace: {
					role: "item",
					workspaceId: "ws",
					collectionId: "items",
					itemId: "one",
					bindingId: "item",
				},
			},
			pages: [{ id: "r1", elements: [{ id: "e" }], html: "<p>row</p>" }],
		}),
	);
	return db;
}

describe("SQLite reads across documents, one method at a time", () => {
	const cases: Array<
		[string, (access: DocumentReferenceAccessOf) => unknown, unknown]
	> = [
		[
			"listDocumentsByCharte",
			(access) => access.listDocumentsByCharte("brand").map((d) => d.name),
			["poster", "row"],
		],
		[
			"listStructuredWorkspaceDocuments",
			(access) =>
				access
					.listStructuredWorkspaceDocuments("ws", { role: "collection" })
					.map((d) => [d.name, d.locked]),
			[["poster", true]],
		],
		[
			"loadDocumentReferences",
			(access) =>
				access
					.loadDocumentReferences({ ids: ["doc-poster"], names: ["row"] })
					.map((d) => d.name),
			["poster", "row"],
		],
		[
			"listPageCollectionBindings",
			(access) =>
				access
					.listPageCollectionBindings({ collection: "clients" })
					.map((b) => [b.documentName, b.pageIndex, b.pageId]),
			[["poster", 1, "p2"]],
		],
		[
			"locatePage",
			(access) => access.locatePage("doc-poster", "p2"),
			{ documentName: "poster", pageIndex: 1, collection: "clients" },
		],
		[
			"countDocuments",
			(access) => [
				access.countDocuments(),
				access.countDocuments({ withoutItemDocuments: true }),
			],
			[2, 1],
		],
		[
			"listDocumentNames",
			(access) => [
				access.listDocumentNames(),
				access.listDocumentNames({ withoutItemDocuments: true }),
			],
			[["poster", "row"], ["poster"]],
		],
		[
			"latestPinnedAt",
			(access) => access.latestPinnedAt(),
			"2026-11-18T08:00:00.000Z",
		],
		[
			"listDocumentsInCategory",
			(access) => access.listDocumentsInCategory("reports").map((d) => d.name),
			["poster", "row"],
		],
		[
			"setDocumentCategories",
			(access) => {
				access.setDocumentCategories([
					{ name: "poster", category: "archive" },
					{ name: "row", category: "archive/rows" },
				]);
				return "written";
			},
			"written",
		],
	];

	it.each(cases)(
		"%s reads neither the html nor the elements of any page",
		(_method, run, expected) => {
			const db = populatedDatabase();
			refusePageContent(db);
			const access = createDocumentReferenceAccess(preparedAtFirstRun(db));
			expect(run(access)).toEqual(expected);
			db.close();
		},
	);

	it("refuses through the same view a statement that reads the html of a page", () => {
		const db = populatedDatabase();
		refusePageContent(db);
		const view = preparedAtFirstRun(db);
		const statement = view.prepare("SELECT pages.html FROM pages");
		expect(() => statement.all()).toThrow(
			/access to pages\.html is prohibited/,
		);
		expect(view.prepare("SELECT pages.id FROM pages").all()).toHaveLength(3);
		db.close();
	});

	it("writes the categories of setDocumentCategories without rewriting a page", () => {
		const db = populatedDatabase();
		refusePageContent(db);
		createDocumentReferenceAccess(preparedAtFirstRun(db)).setDocumentCategories(
			[{ name: "poster", category: "archive" }],
		);
		db.setAuthorizer(null);
		const stored = createDocumentRepository(db).loadOne("poster");
		expect(stored?.category).toBe("archive");
		expect(stored?.pages.map((page) => page.html)).toEqual([
			"<p>one</p>",
			"<p>two</p>",
		]);
		db.close();
	});

	it("writes the active page of setDocumentActivePage without reading or rewriting a page", () => {
		const db = populatedDatabase();
		refusePageContent(db);
		createDocumentRepository(preparedAtFirstRun(db)).setDocumentActivePage(
			"poster",
			1,
		);
		db.setAuthorizer(null);
		const stored = createDocumentRepository(db).loadOne("poster");
		expect(stored?.activePage).toBe(1);
		expect(stored?.pages.map((page) => page.html)).toEqual([
			"<p>one</p>",
			"<p>two</p>",
		]);
		db.close();
	});
});

type DocumentReferenceAccessOf = ReturnType<
	typeof createDocumentReferenceAccess
>;
