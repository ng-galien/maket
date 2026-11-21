import { DatabaseSync } from "node:sqlite";
import { createCollectionValidator } from "@maket/shared";
import { describe, expect, it } from "vitest";
import { createAnnotationRepository } from "./annotation-repository.js";
import { createAssetRepository } from "./asset-repository.js";
import { createCharteRepository } from "./charte-repository.js";
import { createCollectionRepository } from "./collection-repository.js";
import { createDocumentRepository } from "./document-repository.js";
import { initializeSQLiteSchema } from "./schema.js";

describe("SQLite schema migrations", () => {
	it("migrates the real historical shape without losing data", () => {
		const db = historicalDatabaseWithoutIds(5);
		const businessDataBefore = businessData(db);

		initializeSQLiteSchema(db);
		initializeSQLiteSchema(db);

		expect(schemaVersion(db)).toBe(23);
		expect(tableCount(db, "documents")).toBe(2);
		expect(tableCount(db, "pages")).toBe(2);
		expect(hasUniqueDocumentIdIndex(db)).toBe(true);
		expect(integrityCheck(db)).toEqual(["ok"]);
		expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
		expect(businessData(db)).toEqual(businessDataBefore);

		const documents = createDocumentRepository(db);
		const chartes = createCharteRepository(db);
		const collections = createCollectionRepository(
			db,
			createCollectionValidator(),
		);
		const assets = createAssetRepository(db);
		expect(documents.listDocumentNames()).toEqual(["first", "second"]);
		expect(chartes.loadAllChartes()).toHaveLength(1);
		expect(collections.loadAllCollections()).toEqual([]);
		expect(assets.loadAllAssets()).toHaveLength(1);

		db.exec(`
			CREATE TABLE state_fk_probe (
				document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE
			);
		`);
		const firstId = db
			.prepare("SELECT id FROM documents WHERE name = 'first'")
			.get() as { id: string };
		db.prepare("INSERT INTO state_fk_probe (document_id) VALUES (?)").run(
			firstId.id,
		);
		expect(tableCount(db, "state_fk_probe")).toBe(1);
		db.close();
	});

	it("migrates the historical v8 schema to living document state", () => {
		const db = historicalV8Database();
		const dataBefore = collectionData(db);

		initializeSQLiteSchema(db);
		initializeSQLiteSchema(db);

		expect(schemaVersion(db)).toBe(23);
		expect(hasUniqueDocumentIdIndex(db)).toBe(true);
		expect(hasTable(db, "document_states")).toBe(true);
		expect(hasTable(db, "document_state_revisions")).toBe(true);
		expect(
			(
				db
					.prepare("SELECT data_model FROM documents WHERE name = 'first'")
					.get() as { data_model: string }
			).data_model,
		).toBe("collection");
		expect(collectionData(db)).toEqual(dataBefore);
		db.close();
	});

	it("repairs the invalid schema left by the abandoned state migration", () => {
		const db = poisonedStateDatabase();
		const dataBefore = stateData(db);

		initializeSQLiteSchema(db);
		initializeSQLiteSchema(db);

		expect(schemaVersion(db)).toBe(23);
		expect(hasUniqueDocumentIdIndex(db)).toBe(true);
		expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
		expect(createDocumentRepository(db).listDocumentNames()).toHaveLength(2);
		expect(stateData(db)).toEqual(dataBefore);
		expect(
			(
				db
					.prepare(
						"SELECT schema FROM document_state_revisions WHERE document_id = 'doc-first' AND revision = 1",
					)
					.get() as { schema: string }
			).schema,
		).toBe('{"done":"boolean"}');
		db.close();
	});

	it("adds revision schemas to v10 state data without rewriting snapshots", () => {
		const db = historicalV10StateDatabase();
		const dataBefore = stateData(db);

		initializeSQLiteSchema(db);
		initializeSQLiteSchema(db);

		expect(schemaVersion(db)).toBe(23);
		expect(hasColumn(db, "document_state_revisions", "schema")).toBe(true);
		expect(stateData(db)).toEqual(dataBefore);
		const rows = db
			.prepare(
				"SELECT revisions.schema, states.schema AS current_schema FROM document_state_revisions AS revisions JOIN document_states AS states USING (document_id)",
			)
			.all() as Array<{ schema: string; current_schema: string }>;
		expect(rows).toHaveLength(1);
		expect(rows[0]?.schema).toBe(rows[0]?.current_schema);
		db.close();
	});

	it("migrates a v11 database to persistent annotations without rewriting data", () => {
		const db = historicalV11StateDatabase();
		const dataBefore = stateData(db);

		initializeSQLiteSchema(db);
		initializeSQLiteSchema(db);

		expect(schemaVersion(db)).toBe(23);
		expect(hasTable(db, "annotations")).toBe(true);
		expect(annotationColumns(db)).toEqual([
			"created_at",
			"document_id",
			"edited_at",
			"element_id",
			"file",
			"id",
			"page_index",
			"position",
			"text",
			"ts",
			"type",
		]);
		expect(hasAnnotationDocumentCascade(db)).toBe(true);
		expect(stateData(db)).toEqual(dataBefore);

		const annotations = createAnnotationRepository(db);
		annotations.saveAnnotation({
			id: "migration-note",
			docName: "first",
			pageIndex: 0,
			elementId: "title",
			type: "note",
			text: "Preserved",
			ts: 42,
		});
		expect(annotations.loadAnnotations()).toEqual([
			expect.objectContaining({
				id: "migration-note",
				docName: "first",
				text: "Preserved",
			}),
		]);
		expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
		db.close();
	});

	it("refuses to destroy an unsupported legacy database", () => {
		const db = historicalDatabaseWithoutIds(4);

		expect(() => initializeSQLiteSchema(db)).toThrow(
			/schema v4 contains data but cannot be migrated safely/,
		);
		expect(schemaVersion(db)).toBe(4);
		expect(tableCount(db, "documents")).toBe(2);
		expect(tableCount(db, "pages")).toBe(2);
		db.close();
	});

	it("refuses to downgrade a newer database", () => {
		const db = historicalDatabaseWithoutIds(24);

		expect(() => initializeSQLiteSchema(db)).toThrow(
			/schema v24 is newer than supported v23/,
		);
		expect(schemaVersion(db)).toBe(24);
		expect(tableCount(db, "documents")).toBe(2);
		db.close();
	});

	it("rolls back when document ids are duplicated", () => {
		const db = historicalDatabaseWithoutIds(5);
		db.exec("ALTER TABLE documents ADD COLUMN id TEXT;");
		db.exec("UPDATE documents SET id = 'duplicate';");
		const businessDataBefore = businessData(db);

		expect(() => initializeSQLiteSchema(db)).toThrow(/duplicate value/);
		expect(schemaVersion(db)).toBe(5);
		expect(hasUniqueDocumentIdIndex(db)).toBe(false);
		expect(hasTable(db, "collections")).toBe(false);
		expect(hasColumn(db, "pages", "id")).toBe(false);
		expect(hasColumn(db, "pages", "collection")).toBe(false);
		expect(businessData(db)).toEqual(businessDataBefore);
		db.close();
	});

	it("creates a fresh schema idempotently", () => {
		const db = new DatabaseSync(":memory:");
		db.exec("PRAGMA foreign_keys = ON;");

		initializeSQLiteSchema(db);
		initializeSQLiteSchema(db);

		expect(schemaVersion(db)).toBe(23);
		expect(hasUniqueDocumentIdIndex(db)).toBe(true);
		expect(hasTable(db, "collection_cursors")).toBe(true);
		expect(hasTable(db, "structured_workspaces")).toBe(true);
		expect(hasTable(db, "structured_workspace_items")).toBe(true);
		expect(hasColumn(db, "pages", "provenance")).toBe(true);
		expect(hasColumn(db, "pages", "json_forms")).toBe(true);
		expect(integrityCheck(db)).toEqual(["ok"]);
		db.close();
	});

	it("adds an unbounded revision retention to existing document states", () => {
		const db = new DatabaseSync(":memory:");
		db.exec("PRAGMA foreign_keys = ON;");
		initializeSQLiteSchema(db);
		db.exec(`
			INSERT INTO documents (name, id, canvas) VALUES ('doc', 'doc-id', '{}');
			INSERT INTO document_states (document_id, schema) VALUES ('doc-id', '{}');
			INSERT INTO document_state_revisions (document_id, revision, schema, data)
				VALUES ('doc-id', 1, '{}', '{}'), ('doc-id', 2, '{}', '{}');
			ALTER TABLE document_states DROP COLUMN revision_retention;
			PRAGMA user_version = 17;
		`);

		initializeSQLiteSchema(db);

		expect(schemaVersion(db)).toBe(23);
		expect(
			db
				.prepare(
					"SELECT revision_retention AS retention FROM document_states WHERE document_id = 'doc-id'",
				)
				.get(),
		).toEqual({ retention: null });
		expect(tableCount(db, "document_state_revisions")).toBe(2);
		expect(() =>
			db.exec(
				"UPDATE document_states SET revision_retention = -1 WHERE document_id = 'doc-id'",
			),
		).toThrow(/CHECK constraint/);
		db.close();
	});

	it("adds an unpinned pin timestamp to existing documents without touching their revision", () => {
		const db = new DatabaseSync(":memory:");
		db.exec("PRAGMA foreign_keys = ON;");
		initializeSQLiteSchema(db);
		db.exec(`
			INSERT INTO documents (name, id, canvas, updated_at)
				VALUES ('synthesis', 'synthesis-id', '{}', '2026-01-02 03:04:05.006');
			ALTER TABLE documents DROP COLUMN pinned_at;
			PRAGMA user_version = 18;
		`);
		expect(hasColumn(db, "documents", "pinned_at")).toBe(false);

		initializeSQLiteSchema(db);
		initializeSQLiteSchema(db);

		expect(schemaVersion(db)).toBe(23);
		expect(
			db
				.prepare(
					"SELECT pinned_at AS pinnedAt, updated_at AS updatedAt FROM documents WHERE name = 'synthesis'",
				)
				.get(),
		).toEqual({ pinnedAt: null, updatedAt: "2026-01-02 03:04:05.006" });
		const documents = createDocumentRepository(db);
		expect(documents.loadOne("synthesis")?.pinnedAt).toBeNull();
		documents.setDocumentPin("synthesis", "2026-10-10T08:00:00.000Z");
		expect(documents.loadOne("synthesis")?.pinnedAt).toBe(
			"2026-10-10T08:00:00.000Z",
		);
		expect(documents.listTimestamps().get("synthesis")).toBe(
			"2026-01-02 03:04:05.006",
		);
		db.close();
	});

	it("adds an empty edit time to existing annotations", () => {
		const db = new DatabaseSync(":memory:");
		db.exec("PRAGMA foreign_keys = ON;");
		initializeSQLiteSchema(db);
		db.exec(`
			INSERT INTO annotations (id, type, text, ts) VALUES ('note-1', 'note', 'Keep', 1);
			ALTER TABLE annotations DROP COLUMN edited_at;
			PRAGMA user_version = 19;
		`);
		expect(hasColumn(db, "annotations", "edited_at")).toBe(false);

		initializeSQLiteSchema(db);

		expect(schemaVersion(db)).toBe(23);
		expect(
			db.prepare("SELECT text, edited_at AS editedAt FROM annotations").get(),
		).toEqual({ text: "Keep", editedAt: null });
		db.close();
	});

	it("migrates legacy Workspace item ownership to an explicit role", () => {
		const db = new DatabaseSync(":memory:");
		db.exec("PRAGMA foreign_keys = ON;");
		initializeSQLiteSchema(db);
		db.prepare(`
			INSERT INTO documents
				(name, id, category, data_model, canvas, meta, active_page, next_id)
			VALUES (?, ?, ?, ?, ?, ?, 0, 1)
		`).run(
			"item",
			"item-id",
			"Structured Workspaces/Delivery",
			"state",
			'{"format":"A4","orientation":"portrait","w":210,"h":297,"bg":"#fff"}',
			'{"structuredWorkspace":{"workspaceId":"workspace-1","collectionId":"backlog","itemId":"item-1","bindingId":"task"}}',
		);
		db.prepare(`
			INSERT INTO documents
				(name, id, category, data_model, canvas, meta, active_page, next_id)
			VALUES (?, ?, ?, ?, ?, '{}', 0, 1)
		`).run(
			"template",
			"template-id",
			"general",
			"static",
			'{"format":"A4","orientation":"portrait","w":210,"h":297,"bg":"#fff"}',
		);
		db.prepare(`
			INSERT INTO structured_workspaces
				(id, name, data_schema, representation_schema, revision)
			VALUES (?, ?, '{}', ?, 1)
		`).run(
			"workspace-1",
			"Delivery",
			'{"version":1,"collections":{"backlog":{"name":"Backlog","collectionTemplateDocumentId":"template-id","bindings":{"task":{"schemaPath":"","detailTemplateDocumentId":"template-id"}}}}}',
		);
		db.exec("PRAGMA user_version = 16;");

		initializeSQLiteSchema(db);

		expect(
			(
				db
					.prepare(
						"SELECT json_extract(meta, '$.structuredWorkspace.role') AS role FROM documents WHERE id = 'item-id'",
					)
					.get() as { role: string }
			).role,
		).toBe("item");
		expect(
			JSON.parse(
				(
					db
						.prepare("SELECT meta FROM documents WHERE id = 'template-id'")
						.get() as { meta: string }
				).meta,
			).structuredWorkspace,
		).toEqual({
			role: "template",
			workspaceId: "workspace-1",
			templateRoles: [
				{ role: "collection", collectionId: "backlog" },
				{ role: "detail", collectionId: "backlog", bindingId: "task" },
			],
		});
		expect(schemaVersion(db)).toBe(23);
		db.close();
	});

	it("moves each item's current document state into its row, once, for every workspace, with a unique indexed name per workspace, its position becoming its sequence", () => {
		const db = v20DatabaseWithTwoWorkspaces();

		initializeSQLiteSchema(db);

		expect(schemaVersion(db)).toBe(23);
		const items = () =>
			rows(
				db,
				"SELECT workspace_id, id, sequence, collection_id, binding_id, document_id, document_name, json(data) AS data, revision FROM structured_workspace_items ORDER BY workspace_id, sequence",
			);
		const migrated = items();
		expect(migrated).toEqual([
			{
				workspace_id: "ws-a",
				id: "a-1",
				sequence: 1,
				collection_id: "items",
				binding_id: "item",
				document_id: "doc-a-1",
				document_name: "A one",
				data: '{"title":"A one edited","status":"done"}',
				revision: 3,
			},
			{
				workspace_id: "ws-a",
				id: "a-2",
				sequence: 2,
				collection_id: "items",
				binding_id: "item",
				document_id: "doc-a-2",
				document_name: "A two",
				data: '{"title":"A two","status":"todo"}',
				revision: 1,
			},
			{
				workspace_id: "ws-b",
				id: "b-1",
				sequence: 1,
				collection_id: "board",
				binding_id: "card",
				document_id: "doc-b-1",
				document_name: "B one",
				data: '{"title":"B one","status":"doing"}',
				revision: 2,
			},
			{
				workspace_id: "ws-b",
				id: "b-2",
				sequence: 2,
				collection_id: "board",
				binding_id: "card",
				document_id: "doc-b-2",
				document_name: "B two",
				data: null,
				revision: 1,
			},
		]);
		expect(
			rows(db, "SELECT count(*) AS count FROM document_state_revisions"),
		).toEqual([{ count: 5 }]);

		initializeSQLiteSchema(db);
		expect(items()).toEqual(migrated);
		expect(
			rows(
				db,
				"SELECT name FROM pragma_index_list('structured_workspace_items') WHERE name = 'structured_workspace_items_document_name_idx'",
			),
		).toHaveLength(1);
		const insertNamed = db.prepare(
			"INSERT INTO structured_workspace_items (workspace_id, id, sequence, collection_id, binding_id, document_id, document_name, data, revision) VALUES (?, ?, ?, 'items', 'item', ?, ?, '{}', 1)",
		);
		expect(() => insertNamed.run("ws-a", "a-3", 3, "doc-a-3", "A one")).toThrow(
			/UNIQUE constraint failed/,
		);
		insertNamed.run("ws-b", "b-3", 3, "doc-b-3", "A one");

		db.prepare("DELETE FROM documents WHERE id = ?").run("doc-a-2");
		expect(
			rows(
				db,
				"SELECT id FROM structured_workspace_items WHERE workspace_id = 'ws-a' ORDER BY sequence",
			),
		).toEqual([{ id: "a-1" }, { id: "a-2" }]);
		expect(integrityCheck(db)).toEqual(["ok"]);
		db.close();
	});
});

/** A v20 database: two workspaces whose item data lives in their item
 * documents' state revisions, one item document without state. */
function v20DatabaseWithTwoWorkspaces(): DatabaseSync {
	const db = new DatabaseSync(":memory:");
	db.exec("PRAGMA foreign_keys = ON;");
	initializeSQLiteSchema(db);
	db.exec(`
		DROP TABLE structured_workspace_items;
		CREATE TABLE structured_workspace_items (
			workspace_id TEXT NOT NULL REFERENCES structured_workspaces(id) ON DELETE CASCADE,
			id           TEXT NOT NULL,
			position     INTEGER NOT NULL,
			collection_id TEXT NOT NULL,
			binding_id   TEXT NOT NULL,
			document_id  TEXT NOT NULL UNIQUE REFERENCES documents(id) ON DELETE CASCADE,
			created_at   TEXT NOT NULL DEFAULT (datetime('now')),
			PRIMARY KEY (workspace_id, id),
			UNIQUE (workspace_id, collection_id, position)
		);
	`);
	const canvas =
		'{"format":"A4","orientation":"portrait","w":210,"h":297,"bg":"#fff"}';
	const insertDocument = db.prepare(`
		INSERT INTO documents (name, id, category, data_model, canvas, meta, active_page, next_id)
		VALUES (?, ?, 'Structured Workspaces/x', ?, ?, ?, 0, 1)
	`);
	const insertState = db.prepare(
		"INSERT INTO document_states (document_id, schema) VALUES (?, '{}')",
	);
	const insertRevision = db.prepare(
		"INSERT INTO document_state_revisions (document_id, revision, schema, data) VALUES (?, ?, '{}', ?)",
	);
	const insertWorkspace = db.prepare(`
		INSERT INTO structured_workspaces (id, name, data_schema, representation_schema, revision)
		VALUES (?, ?, '{}', '{"version":1,"collections":{}}', 1)
	`);
	const insertItem = db.prepare(`
		INSERT INTO structured_workspace_items (workspace_id, id, position, collection_id, binding_id, document_id)
		VALUES (?, ?, ?, ?, ?, ?)
	`);
	insertWorkspace.run("ws-a", "A");
	insertWorkspace.run("ws-b", "B");
	const items: Array<
		[string, string, number, string, string, string, string, string[]]
	> = [
		[
			"ws-a",
			"a-1",
			0,
			"items",
			"item",
			"doc-a-1",
			"A one",
			[
				'{"title":"A one","status":"todo"}',
				'{"title":"A one","status":"doing"}',
				'{"title":"A one edited","status":"done"}',
			],
		],
		[
			"ws-a",
			"a-2",
			1,
			"items",
			"item",
			"doc-a-2",
			"A two",
			['{"title":"A two","status":"todo"}'],
		],
		[
			"ws-b",
			"b-1",
			0,
			"board",
			"card",
			"doc-b-1",
			"B one",
			[
				'{"title":"B one","status":"todo"}',
				'{"title":"B one","status":"doing"}',
			],
		],
		["ws-b", "b-2", 1, "board", "card", "doc-b-2", "B two", []],
	];
	for (const [
		workspace,
		id,
		position,
		collection,
		binding,
		documentId,
		name,
		revisions,
	] of items) {
		insertDocument.run(
			name,
			documentId,
			revisions.length > 0 ? "state" : "static",
			canvas,
			JSON.stringify({
				structuredWorkspace: {
					role: "item",
					workspaceId: workspace,
					collectionId: collection,
					itemId: id,
					bindingId: binding,
				},
			}),
		);
		if (revisions.length > 0) insertState.run(documentId);
		for (const [index, data] of revisions.entries())
			insertRevision.run(documentId, index + 1, data);
		insertItem.run(workspace, id, position, collection, binding, documentId);
	}
	db.prepare(
		"DELETE FROM document_state_revisions WHERE document_id = 'doc-a-1' AND revision = 1",
	).run();
	db.exec("PRAGMA user_version = 20;");
	return db;
}

function historicalDatabaseWithoutIds(version: number): DatabaseSync {
	const db = new DatabaseSync(":memory:");
	db.exec("PRAGMA foreign_keys = ON;");
	db.exec(`
		CREATE TABLE documents (
			name TEXT PRIMARY KEY,
			category TEXT NOT NULL DEFAULT 'general',
			canvas TEXT NOT NULL,
			meta TEXT NOT NULL DEFAULT '{}',
			active_page INTEGER NOT NULL DEFAULT 0,
			next_id INTEGER NOT NULL DEFAULT 1,
			created_at TEXT NOT NULL DEFAULT (datetime('now')),
			updated_at TEXT NOT NULL DEFAULT (datetime('now'))
		);
		CREATE TABLE pages (
			doc_name TEXT NOT NULL REFERENCES documents(name) ON DELETE CASCADE,
			idx INTEGER NOT NULL,
			name TEXT NOT NULL DEFAULT 'Page 1',
			html TEXT,
			elements TEXT NOT NULL DEFAULT '[]',
			canvas TEXT,
			PRIMARY KEY (doc_name, idx)
		);
		CREATE TABLE chartes (
			name TEXT PRIMARY KEY,
			data TEXT NOT NULL DEFAULT '{}',
			created_at TEXT NOT NULL DEFAULT (datetime('now')),
			updated_at TEXT NOT NULL DEFAULT (datetime('now'))
		);
		CREATE TABLE assets (
			filename TEXT PRIMARY KEY,
			title TEXT,
			description TEXT,
			category TEXT,
			tags TEXT NOT NULL DEFAULT '[]',
			credit TEXT,
			width INTEGER,
			height INTEGER,
			orientation TEXT,
			created_at TEXT NOT NULL DEFAULT (datetime('now'))
		);
		INSERT INTO documents (name, canvas) VALUES
			('first', '{"format":"A4","orientation":"portrait","w":210,"h":297,"bg":"#fff"}'),
			('second', '{"format":"A4","orientation":"portrait","w":210,"h":297,"bg":"#fff"}');
		INSERT INTO pages (doc_name, idx, html) VALUES
			('first', 0, '<p>First</p>'),
			('second', 0, '<p>Second</p>');
		INSERT INTO chartes (name, data) VALUES ('brand', '{"colors":["#123456"]}');
		INSERT INTO assets (filename, title, tags, width, height)
		VALUES ('logo.png', 'Logo', '["brand"]', 120, 80);
		PRAGMA user_version = ${version};
	`);
	return db;
}

function poisonedStateDatabase(): DatabaseSync {
	const db = historicalV8Database();
	db.exec(
		"ALTER TABLE documents ADD COLUMN data_model TEXT NOT NULL DEFAULT 'static';",
	);
	db.exec(
		"UPDATE documents SET data_model = 'collection' WHERE name = 'first';",
	);
	db.exec(`
		CREATE TABLE document_states (
			document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
			schema TEXT NOT NULL CHECK (json_valid(schema)),
			created_at TEXT NOT NULL DEFAULT (datetime('now'))
		);
		CREATE TABLE document_state_revisions (
			document_id TEXT NOT NULL REFERENCES document_states(document_id) ON DELETE CASCADE,
			revision INTEGER NOT NULL CHECK (revision > 0),
			data TEXT NOT NULL CHECK (json_valid(data)),
			created_at TEXT NOT NULL DEFAULT (datetime('now')),
			PRIMARY KEY (document_id, revision)
		);
		PRAGMA foreign_keys = OFF;
		INSERT INTO document_states (document_id, schema)
		VALUES ('doc-first', '{"done":"boolean"}');
		INSERT INTO document_state_revisions (document_id, revision, data)
		VALUES ('doc-first', 1, '{"done":false}');
		PRAGMA foreign_keys = ON;
		PRAGMA user_version = 9;
	`);
	return db;
}

function historicalV10StateDatabase(): DatabaseSync {
	const db = poisonedStateDatabase();
	db.exec(
		"CREATE UNIQUE INDEX documents_id_unique_idx ON documents(id); PRAGMA user_version = 10;",
	);
	return db;
}

function historicalV11StateDatabase(): DatabaseSync {
	const db = historicalV10StateDatabase();
	db.exec(`
		ALTER TABLE document_state_revisions ADD COLUMN schema TEXT;
		UPDATE document_state_revisions
		SET schema = (
			SELECT document_states.schema
			FROM document_states
			WHERE document_states.document_id = document_state_revisions.document_id
		);
		PRAGMA user_version = 11;
	`);
	return db;
}

function historicalV8Database(): DatabaseSync {
	const db = historicalDatabaseWithoutIds(8);
	db.exec("ALTER TABLE documents ADD COLUMN id TEXT;");
	db.exec("UPDATE documents SET id = 'doc-' || name;");
	db.exec("ALTER TABLE pages ADD COLUMN id TEXT;");
	db.exec("UPDATE pages SET id = 'page-' || doc_name || '-' || idx;");
	db.exec("ALTER TABLE pages ADD COLUMN collection TEXT;");
	db.exec(`
		CREATE TABLE collections (
			name TEXT PRIMARY KEY,
			description TEXT,
			schema TEXT NOT NULL CHECK (json_valid(schema)),
			created_at TEXT NOT NULL DEFAULT (datetime('now')),
			updated_at TEXT NOT NULL DEFAULT (datetime('now'))
		);
		CREATE TABLE collection_rows (
			collection_name TEXT NOT NULL REFERENCES collections(name) ON DELETE CASCADE,
			id TEXT NOT NULL,
			position INTEGER NOT NULL,
			data TEXT NOT NULL CHECK (json_valid(data)),
			created_at TEXT NOT NULL DEFAULT (datetime('now')),
			updated_at TEXT NOT NULL DEFAULT (datetime('now')),
			PRIMARY KEY (collection_name, id)
		);
		CREATE UNIQUE INDEX collection_rows_position_idx
			ON collection_rows(collection_name, position);
		INSERT INTO collections (name, schema) VALUES ('clients', '{"name":"string"}');
		INSERT INTO collection_rows (collection_name, id, position, data)
		VALUES ('clients', 'client-1', 0, '{"name":"Ada"}');
		UPDATE pages SET collection = 'clients' WHERE doc_name = 'first';
	`);
	return db;
}

function schemaVersion(db: DatabaseSync): number {
	return (db.prepare("PRAGMA user_version").get() as { user_version: number })
		.user_version;
}

function tableCount(db: DatabaseSync, table: string): number {
	return (
		db.prepare(`SELECT count(*) AS count FROM ${table}`).get() as {
			count: number;
		}
	).count;
}

function hasUniqueDocumentIdIndex(db: DatabaseSync): boolean {
	const rows = db
		.prepare(
			`SELECT indexes.name
			 FROM pragma_index_list('documents') AS indexes
			 JOIN pragma_index_info(indexes.name) AS columns
			 WHERE indexes."unique" = 1
			 GROUP BY indexes.name
			 HAVING count(*) = 1 AND max(columns.name = 'id') = 1`,
		)
		.all();
	return rows.length > 0;
}

function integrityCheck(db: DatabaseSync): string[] {
	return (
		db.prepare("PRAGMA integrity_check").all() as Array<Record<string, unknown>>
	).map((row) => String(Object.values(row)[0]));
}

function hasTable(db: DatabaseSync, table: string): boolean {
	return Boolean(
		db
			.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
			.get(table),
	);
}

function hasColumn(db: DatabaseSync, table: string, column: string): boolean {
	return (
		db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>
	).some((entry) => entry.name === column);
}

function annotationColumns(db: DatabaseSync): string[] {
	return (
		db.prepare("PRAGMA table_info(annotations)").all() as Array<{
			name: string;
		}>
	)
		.map((column) => column.name)
		.sort();
}

function hasAnnotationDocumentCascade(db: DatabaseSync): boolean {
	return (
		db.prepare("PRAGMA foreign_key_list(annotations)").all() as Array<{
			from: string;
			table: string;
			to: string;
			on_delete: string;
		}>
	).some(
		(key) =>
			key.from === "document_id" &&
			key.table === "documents" &&
			key.to === "id" &&
			key.on_delete.toUpperCase() === "CASCADE",
	);
}

function businessData(db: DatabaseSync): Record<string, unknown[]> {
	return {
		documents: rows(
			db,
			"SELECT name, category, canvas, meta, active_page, next_id FROM documents ORDER BY name",
		),
		pages: rows(
			db,
			"SELECT doc_name, idx, name, html, elements, canvas FROM pages ORDER BY doc_name, idx",
		),
		chartes: rows(db, "SELECT name, data FROM chartes ORDER BY name"),
		assets: rows(
			db,
			"SELECT filename, title, description, category, tags, credit, width, height, orientation FROM assets ORDER BY filename",
		),
	};
}

function stateData(db: DatabaseSync): Record<string, unknown[]> {
	return {
		documents: documentRowsBeforePins(db),
		pages: pageBusinessRows(db),
		collections: rows(db, "SELECT * FROM collections ORDER BY name"),
		collectionRows: rows(
			db,
			"SELECT * FROM collection_rows ORDER BY collection_name, position",
		),
		states: rows(
			db,
			"SELECT document_id, schema, created_at FROM document_states ORDER BY document_id",
		),
		revisions: rows(
			db,
			"SELECT document_id, revision, data, created_at FROM document_state_revisions ORDER BY document_id, revision",
		),
	};
}

function collectionData(db: DatabaseSync): Record<string, unknown[]> {
	return {
		documents: rows(
			db,
			"SELECT name, id, category, canvas, meta, active_page, next_id FROM documents ORDER BY name",
		),
		pages: pageBusinessRows(db),
		collections: rows(db, "SELECT * FROM collections ORDER BY name"),
		collectionRows: rows(
			db,
			"SELECT * FROM collection_rows ORDER BY collection_name, position",
		),
	};
}

/** Every document column except the v19 pin, which migrations add as null. */
function documentRowsBeforePins(db: DatabaseSync): unknown[] {
	return (
		db.prepare("SELECT * FROM documents ORDER BY name").all() as Array<
			Record<string, unknown>
		>
	).map(({ pinned_at, ...row }) => {
		expect(pinned_at ?? null).toBeNull();
		return row;
	});
}

function rows(db: DatabaseSync, sql: string): unknown[] {
	return db.prepare(sql).all();
}

function pageBusinessRows(db: DatabaseSync): unknown[] {
	return rows(
		db,
		"SELECT doc_name, idx, id, name, html, elements, canvas, collection FROM pages ORDER BY doc_name, idx",
	);
}
