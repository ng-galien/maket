import {
	createDocumentReference,
	type DocumentReference,
	type DocumentRepository,
} from "@maket/store";
import type { Implementation } from "./implementation.js";
import {
	NEXT_DOCUMENT_UPDATED_AT,
	type Session,
	type TenantScope,
} from "./session.js";

/** The reads across documents and the category write, on statements that
 * name no page column but `doc_name`, `idx`, `id` and `collection`. */
export type DocumentReferenceAccess = Implementation<
	Pick<
		DocumentRepository,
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
	>
>;

interface ReferenceRow {
	id: string;
	name: string;
	category: string;
	data_model: DocumentReference["dataModel"];
	locked: unknown;
	owner: unknown;
	generated: unknown;
	inline: unknown;
}

interface BindingRow {
	document_id: string;
	document_name: string;
	page_index: number | string;
	page_id: string;
	collection: string;
}

const NOT_ITEM =
	"(documents.meta #>> '{structuredWorkspace,role}') IS DISTINCT FROM 'item'";

const ORDER = "ORDER BY documents.updated_at ASC, documents.name ASC";

// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
// The statement catalog of the reads across PostgreSQL documents.
function referenceStatements(scope: TenantScope) {
	const reference = `
    SELECT documents.id, documents.name, documents.category, documents.data_model,
      documents.meta -> 'locked' AS locked,
      documents.meta -> 'structuredWorkspace' AS owner,
      documents.meta -> 'structuredWorkspaceGenerated' AS generated,
      documents.meta -> 'structuredWorkspaceInline' AS inline
    FROM maket.documents AS documents
    WHERE ${scope.is("documents")}`;
	return {
		byCharte: `${reference} AND (documents.meta ->> 'charte') = $2 ${ORDER}`,
		byWorkspace: `${reference}
      AND (documents.meta #>> '{structuredWorkspace,workspaceId}') = $2
      AND ($3::text IS NULL OR (documents.meta #>> '{structuredWorkspace,role}') = $3)
      AND ($4::text IS NULL OR (documents.meta #>> '{structuredWorkspace,collectionId}') = $4)
      ${ORDER}`,
		byKeys: `${reference}
      AND (documents.id = ANY($2::text[]) OR documents.name = ANY($3::text[]))
      ${ORDER}`,
		inCategory: `${reference}
      AND (documents.category = $2 OR starts_with(documents.category, $3))
      ${ORDER}`,
		bindings: `
      SELECT documents.id AS document_id, pages.doc_name AS document_name,
        pages.idx AS page_index, pages.id AS page_id, pages.collection
      FROM maket.pages AS pages
      JOIN maket.documents AS documents
        ON documents.tenant_id = pages.tenant_id AND documents.name = pages.doc_name
      WHERE ${scope.is("pages")} AND pages.collection IS NOT NULL
        AND ($2::text IS NULL OR pages.collection = $2)
      ORDER BY pages.doc_name ASC, pages.idx ASC`,
		locate: `
      SELECT pages.doc_name AS document_name, pages.idx AS page_index, pages.collection
      FROM maket.pages AS pages
      JOIN maket.documents AS documents
        ON documents.tenant_id = pages.tenant_id AND documents.name = pages.doc_name
      WHERE ${scope.is("pages")} AND documents.id = $2 AND pages.id = $3`,
		count: `SELECT count(*) AS count FROM maket.documents AS documents WHERE ${scope.is("documents")}`,
		countButItems: `SELECT count(*) AS count FROM maket.documents AS documents
      WHERE ${scope.is("documents")} AND ${NOT_ITEM}`,
		names: `SELECT documents.name FROM maket.documents AS documents
      WHERE ${scope.is("documents")} ${ORDER}`,
		namesButItems: `SELECT documents.name FROM maket.documents AS documents
      WHERE ${scope.is("documents")} AND ${NOT_ITEM} ${ORDER}`,
		latestPin: `SELECT max(pinned_at) AS pinned_at FROM maket.documents
      WHERE ${scope.is()} AND pinned_at IS NOT NULL`,
		setCategory: `UPDATE maket.documents AS documents
      SET category = $3, updated_at = ${NEXT_DOCUMENT_UPDATED_AT}
      WHERE ${scope.is("documents")} AND name = $2`,
	};
}

export function createDocumentReferenceAccess(
	scope: TenantScope,
): DocumentReferenceAccess {
	const sql = referenceStatements(scope);
	const references = async (
		db: Session,
		statement: string,
		values: unknown[],
	) => (await db.rows<ReferenceRow>(statement, values)).map(referenceFromRow);
	return {
		listDocumentsByCharte: (db, charte) =>
			references(db, sql.byCharte, [charte]),
		listStructuredWorkspaceDocuments: (db, workspaceId, filter) =>
			references(db, sql.byWorkspace, [
				workspaceId,
				filter?.role ?? null,
				filter?.collectionId ?? null,
			]),
		loadDocumentReferences: (db, keys) =>
			references(db, sql.byKeys, [
				[...(keys.ids ?? [])],
				[...(keys.names ?? [])],
			]),
		async listPageCollectionBindings(db, filter) {
			return (
				await db.rows<BindingRow>(sql.bindings, [filter?.collection ?? null])
			).map((row) => ({
				documentId: row.document_id,
				documentName: row.document_name,
				pageIndex: Number(row.page_index),
				pageId: row.page_id,
				collection: row.collection,
			}));
		},
		async locatePage(db, documentId, pageId) {
			const row = await db.row<{
				document_name: string;
				page_index: number | string;
				collection: string | null;
			}>(sql.locate, [documentId, pageId]);
			return row
				? {
						documentName: row.document_name,
						pageIndex: Number(row.page_index),
						collection: row.collection,
					}
				: null;
		},
		async countDocuments(db, options) {
			const row = await db.row<{ count: string }>(
				options?.withoutItemDocuments ? sql.countButItems : sql.count,
			);
			return Number(row?.count ?? 0);
		},
		async listDocumentNames(db, options) {
			return (
				await db.rows<{ name: string }>(
					options?.withoutItemDocuments ? sql.namesButItems : sql.names,
				)
			).map((row) => row.name);
		},
		async latestPinnedAt(db) {
			return (
				(await db.row<{ pinned_at: string | null }>(sql.latestPin))
					?.pinned_at ?? null
			);
		},
		listDocumentsInCategory: (db, path) =>
			references(db, sql.inCategory, [path, `${path}/`]),
		async setDocumentCategories(db, moves) {
			for (const move of moves)
				await db.run(sql.setCategory, [move.name, move.category]);
		},
	};
}

function referenceFromRow(row: ReferenceRow): DocumentReference {
	return createDocumentReference({
		id: row.id,
		name: row.name,
		category: row.category,
		dataModel: row.data_model,
		locked: row.locked,
		owner: row.owner,
		generated: row.generated,
		inline: row.inline,
	});
}
