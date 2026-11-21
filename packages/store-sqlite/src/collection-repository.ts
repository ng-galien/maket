import type { DatabaseSync, StatementSync } from "node:sqlite";
import type {
	CitedSchemas,
	Collection,
	CollectionValidator,
} from "@maket/shared";
import {
	citedSchemasFrom,
	formatCollectionTemplateIssues,
} from "@maket/shared";
import type { CollectionRepository, CollectionSchemaEntry } from "@maket/store";
import type { Synchronous } from "./synchronous.js";

const COLLECTION_UPSERT_SQL = `
  INSERT INTO collections (name, description, schema, created_at, updated_at)
  VALUES ($name, $description, $schema, datetime('now'), datetime('now'))
  ON CONFLICT(name) DO UPDATE SET
    description = excluded.description,
    schema      = excluded.schema,
    updated_at  = datetime('now')
`;

const COLLECTION_SCHEMA_BY_ID_SQL = `
  SELECT name, schema FROM collections WHERE json_extract(schema, '$."$id"') = ?
  ORDER BY updated_at DESC, name DESC LIMIT 1
`;

const COLLECTION_ROW_INSERT_SQL = `
  INSERT INTO collection_rows (collection_name, id, position, data, created_at, updated_at)
  VALUES ($collection_name, $id, $position, $data, datetime('now'), datetime('now'))
`;

export function createCollectionRepository(
	db: DatabaseSync,
	validator: CollectionValidator,
): Synchronous<CollectionRepository> {
	const statements = prepareCollectionStatements(db);
	const schemaStatement = db.prepare(COLLECTION_SCHEMA_BY_ID_SQL);

	return {
		saveCollection(c, options = {}) {
			const extra = options.citedSchemas;
			const cited = citedSchemasFrom(
				c.schema,
				(id) => extra?.get(id) ?? schemaById(schemaStatement, id)?.schema,
			);
			assertValidCollection(validator, c, cited);
			db.exec("SAVEPOINT maket_repository");
			try {
				statements.collectionUpsert.run({
					name: c.name,
					description: c.description ?? null,
					schema: JSON.stringify(c.schema),
				});
				statements.collectionDeleteRows.run(c.name);
				for (const member of c.members) {
					statements.collectionRowInsert.run({
						collection_name: c.name,
						id: member.id,
						position: member.position,
						data: JSON.stringify(member.data),
					});
				}
				db.exec("RELEASE maket_repository");
			} catch (e) {
				db.exec("ROLLBACK TO maket_repository; RELEASE maket_repository");
				throw e;
			}
		},
		loadAllCollections() {
			const rows = statements.collectionSelectAll.all() as any[];
			return rows.map((member) =>
				collectionFromStorageRows(
					member,
					statements.collectionRowsByName.all(member.name) as any[],
				),
			);
		},
		loadCollection(name) {
			const member = statements.collectionSelectOne.get(name) as any;
			if (!member) return null;
			return collectionFromStorageRows(
				member,
				statements.collectionRowsByName.all(member.name) as any[],
			);
		},
		loadCollectionSchema(id) {
			return schemaById(schemaStatement, id);
		},
		deleteCollection(name) {
			const result = statements.collectionDelete.run(name);
			return result.changes > 0;
		},
	};
}

/** The last saved collection of the library whose schema has the `$id` `id`. */
function schemaById(
	statement: StatementSync,
	id: string,
): CollectionSchemaEntry | null {
	const row = statement.get(id) as { name: string; schema: string } | undefined;
	return row ? { name: row.name, schema: JSON.parse(row.schema) } : null;
}

function prepareCollectionStatements(db: DatabaseSync): {
	collectionUpsert: StatementSync;
	collectionDeleteRows: StatementSync;
	collectionDelete: StatementSync;
	collectionRowInsert: StatementSync;
	collectionSelectAll: StatementSync;
	collectionSelectOne: StatementSync;
	collectionRowsByName: StatementSync;
} {
	return {
		collectionUpsert: db.prepare(COLLECTION_UPSERT_SQL),
		collectionDeleteRows: db.prepare(
			"DELETE FROM collection_rows WHERE collection_name = ?",
		),
		collectionDelete: db.prepare("DELETE FROM collections WHERE name = ?"),
		collectionRowInsert: db.prepare(COLLECTION_ROW_INSERT_SQL),
		collectionSelectAll: db.prepare(
			"SELECT * FROM collections ORDER BY updated_at ASC",
		),
		collectionSelectOne: db.prepare("SELECT * FROM collections WHERE name = ?"),
		collectionRowsByName: db.prepare(
			"SELECT * FROM collection_rows WHERE collection_name = ? ORDER BY position ASC",
		),
	};
}

function assertValidCollection(
	validator: CollectionValidator,
	collection: Collection,
	cited: CitedSchemas,
): void {
	const issues = validator.validateCollection(collection, cited);
	if (issues.length > 0) {
		throw new Error(formatCollectionTemplateIssues(issues));
	}
}

function collectionFromStorageRows(member: any, rowData: any[]): Collection {
	return {
		name: member.name,
		description: member.description ?? undefined,
		schema: JSON.parse(member.schema),
		members: rowData.map((item) => ({
			id: item.id,
			position: item.position,
			data: JSON.parse(item.data),
		})),
	};
}
