import type { DatabaseSync, StatementSync } from "node:sqlite";
import {
	createDocumentReference,
	type DocumentReference,
	type DocumentRepository,
	type PageCollectionBinding,
} from "@maket/store";
import { NEXT_DOCUMENT_UPDATED_AT_SQL } from "./document-timestamp.js";
import type { Synchronous } from "./synchronous.js";

/** The reads across documents and the category write, on statements of
 * their own that name no page column but `doc_name`, `idx`, `id` and
 * `collection`. */
export type DocumentReferenceAccess = Pick<
	Synchronous<DocumentRepository>,
	| "listDocumentsByCharte"
	| "listStructuredWorkspaceDocuments"
	| "loadDocumentReferences"
	| "listPageCollectionBindings"
	| "locatePage"
	| "countDocuments"
	| "listDocumentNames"
	| "latestPinnedAt"
	| "listDocumentsInCategory"
	| "setDocumentCategories"
>;

interface ReferenceRow {
	id: string;
	name: string;
	category: string;
	data_model: DocumentReference["dataModel"];
	locked: string | null;
	owner: string | null;
	generated: string | null;
	inline: string | null;
}

interface BindingRow {
	document_id: string;
	document_name: string;
	page_index: number;
	page_id: string;
	collection: string;
}

const NOT_ITEM_SQL =
	"json_extract(documents.meta, '$.structuredWorkspace.role') IS NOT 'item'";

const ORDER_SQL = "ORDER BY documents.updated_at ASC, documents.name ASC";

const REFERENCE_SQL = `
  SELECT documents.id, documents.name, documents.category, documents.data_model,
    documents.meta -> '$.locked' AS locked,
    documents.meta -> '$.structuredWorkspace' AS owner,
    documents.meta -> '$.structuredWorkspaceGenerated' AS generated,
    documents.meta -> '$.structuredWorkspaceInline' AS inline
  FROM documents`;

const BINDING_SQL = `
  SELECT documents.id AS document_id, pages.doc_name AS document_name,
    pages.idx AS page_index, pages.id AS page_id, pages.collection AS collection
  FROM pages JOIN documents ON documents.name = pages.doc_name
  WHERE pages.collection IS NOT NULL
    AND ($collection IS NULL OR pages.collection = $collection)
  ORDER BY pages.doc_name ASC, pages.idx ASC`;

// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
// The prepared-statement catalog of the reads across SQLite documents.
function prepareReferenceStatements(db: DatabaseSync) {
	return {
		byCharte: db.prepare(
			`${REFERENCE_SQL} WHERE json_extract(documents.meta, '$.charte') = $charte ${ORDER_SQL}`,
		),
		byWorkspace: db.prepare(`${REFERENCE_SQL}
      WHERE json_extract(documents.meta, '$.structuredWorkspace.workspaceId') = $workspace
        AND ($role IS NULL OR json_extract(documents.meta, '$.structuredWorkspace.role') = $role)
        AND ($collection IS NULL OR json_extract(documents.meta, '$.structuredWorkspace.collectionId') = $collection)
      ${ORDER_SQL}`),
		byKeys: db.prepare(`${REFERENCE_SQL}
      WHERE documents.id IN (SELECT value FROM json_each($ids))
         OR documents.name IN (SELECT value FROM json_each($names))
      ${ORDER_SQL}`),
		inCategory: db.prepare(`${REFERENCE_SQL}
      WHERE documents.category = $path
         OR substr(documents.category, 1, length($prefix)) = $prefix
      ${ORDER_SQL}`),
		bindings: db.prepare(BINDING_SQL),
		locate: db.prepare(`
      SELECT pages.doc_name AS document_name, pages.idx AS page_index,
        pages.collection AS collection
      FROM pages JOIN documents ON documents.name = pages.doc_name
      WHERE documents.id = $document AND pages.id = $page`),
		count: db.prepare("SELECT count(*) AS count FROM documents"),
		countButItems: db.prepare(
			`SELECT count(*) AS count FROM documents WHERE ${NOT_ITEM_SQL}`,
		),
		names: db.prepare(`SELECT documents.name FROM documents ${ORDER_SQL}`),
		namesButItems: db.prepare(
			`SELECT documents.name FROM documents WHERE ${NOT_ITEM_SQL} ${ORDER_SQL}`,
		),
		latestPin: db.prepare(
			"SELECT max(pinned_at) AS pinned_at FROM documents WHERE pinned_at IS NOT NULL",
		),
		setCategory: db.prepare(
			`UPDATE documents SET category = $category, updated_at = ${NEXT_DOCUMENT_UPDATED_AT_SQL} WHERE name = $name`,
		),
	};
}

export function createDocumentReferenceAccess(
	db: DatabaseSync,
): DocumentReferenceAccess {
	const statements = prepareReferenceStatements(db);
	const references = (statement: StatementSync, values: object) =>
		(statement.all(values as never) as unknown as ReferenceRow[]).map(
			referenceFromRow,
		);
	return {
		listDocumentsByCharte: (charte) =>
			references(statements.byCharte, { charte }),
		listStructuredWorkspaceDocuments: (workspace, filter) =>
			references(statements.byWorkspace, {
				workspace,
				role: filter?.role ?? null,
				collection: filter?.collectionId ?? null,
			}),
		loadDocumentReferences: (keys) =>
			references(statements.byKeys, {
				ids: JSON.stringify(keys.ids ?? []),
				names: JSON.stringify(keys.names ?? []),
			}),
		listPageCollectionBindings: (filter) =>
			(
				statements.bindings.all({
					collection: filter?.collection ?? null,
				}) as unknown as BindingRow[]
			).map(bindingFromRow),
		locatePage(documentId, pageId) {
			const row = statements.locate.get({
				document: documentId,
				page: pageId,
			}) as
				| {
						document_name: string;
						page_index: number;
						collection: string | null;
				  }
				| undefined;
			return row
				? {
						documentName: row.document_name,
						pageIndex: Number(row.page_index),
						collection: row.collection,
					}
				: null;
		},
		countDocuments(options) {
			const statement = options?.withoutItemDocuments
				? statements.countButItems
				: statements.count;
			return Number((statement.get() as { count: number }).count);
		},
		listDocumentNames: (options) =>
			(
				(options?.withoutItemDocuments
					? statements.namesButItems
					: statements.names
				).all() as Array<{ name: string }>
			).map((row) => row.name),
		latestPinnedAt: () =>
			(statements.latestPin.get() as { pinned_at: string | null }).pinned_at ??
			null,
		listDocumentsInCategory: (path) =>
			references(statements.inCategory, { path, prefix: `${path}/` }),
		setDocumentCategories(moves) {
			db.exec("SAVEPOINT maket_repository");
			try {
				for (const move of moves)
					statements.setCategory.run({
						name: move.name,
						category: move.category,
					});
				db.exec("RELEASE maket_repository");
			} catch (error) {
				db.exec("ROLLBACK TO maket_repository; RELEASE maket_repository");
				throw error;
			}
		},
	};
}

function referenceFromRow(row: ReferenceRow): DocumentReference {
	return createDocumentReference({
		id: row.id,
		name: row.name,
		category: row.category,
		dataModel: row.data_model,
		locked: jsonValue(row.locked),
		owner: jsonValue(row.owner),
		generated: jsonValue(row.generated),
		inline: jsonValue(row.inline),
	});
}

function bindingFromRow(row: BindingRow): PageCollectionBinding {
	return {
		documentId: row.document_id,
		documentName: row.document_name,
		pageIndex: Number(row.page_index),
		pageId: row.page_id,
		collection: row.collection,
	};
}

function jsonValue(text: string | null): unknown {
	return text === null ? undefined : JSON.parse(text);
}
