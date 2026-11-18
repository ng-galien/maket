import crypto from "node:crypto";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import {
	createDocument,
	createDocumentSummary,
	type Document,
	type DocumentRepository,
	type DocumentSummary,
	ownedByStructuredWorkspace,
	type Page,
} from "@maket/store";
import { createDocumentReferenceAccess } from "./document-reference-reader.js";
import {
	DOCUMENT_NOW_SQL,
	NEXT_DOCUMENT_UPDATED_AT_SQL,
} from "./document-timestamp.js";
import type { Synchronous } from "./synchronous.js";

const DOC_UPSERT_SQL = `
  INSERT INTO documents (name, id, category, data_model, canvas, meta, active_page, next_id, pinned_at, created_at, updated_at)
  VALUES ($name, $id, $category, $data_model, $canvas, $meta, $active_page, $next_id, $pinned_at, ${DOCUMENT_NOW_SQL}, ${DOCUMENT_NOW_SQL})
  ON CONFLICT(name) DO UPDATE SET
    id          = coalesce(excluded.id, documents.id),
    category    = excluded.category,
    data_model  = excluded.data_model,
    canvas      = excluded.canvas,
    meta        = excluded.meta,
    active_page = excluded.active_page,
    next_id     = excluded.next_id,
    pinned_at   = excluded.pinned_at,
    updated_at  = ${NEXT_DOCUMENT_UPDATED_AT_SQL}
`;

const PAGE_UPSERT_SQL = `
  INSERT INTO pages (doc_name, idx, id, name, html, json_forms, elements, canvas, collection, provenance)
  VALUES ($doc_name, $idx, $id, $name, $html, $json_forms, $elements, $canvas, $collection, $provenance)
  ON CONFLICT(doc_name, idx) DO UPDATE SET
    id         = coalesce(excluded.id, pages.id),
    name       = excluded.name,
    html       = excluded.html,
		json_forms = excluded.json_forms,
    elements   = excluded.elements,
    canvas     = excluded.canvas,
    collection = excluded.collection,
		provenance = excluded.provenance
`;

export function createDocumentRepository(
	db: DatabaseSync,
): Synchronous<DocumentRepository> {
	const statements = prepareDocumentStatements(db);
	const listDocumentSummaries = createDocumentSummaryReader(db);
	const references = createDocumentReferenceAccess(db);

	function saveDocInner(d: Document): void {
		statements.docUpsert.run({
			name: d.name,
			id: d.id,
			category: d.category || "general",
			data_model: d.dataModel,
			canvas: JSON.stringify(d.canvas),
			meta: JSON.stringify(d.meta || {}),
			active_page: d.activePage,
			next_id: d.nextId,
			pinned_at: d.pinnedAt ?? null,
		});
		statements.pageDeleteByDoc.run({ doc_name: d.name });
		for (let i = 0; i < d.pages.length; i++) {
			const p = d.pages[i];
			if (!p) continue;
			statements.pageUpsert.run({
				doc_name: d.name,
				idx: i,
				id: p.id,
				name: p.name || `Page ${i + 1}`,
				html: p.html || null,
				json_forms: p.jsonForms ? JSON.stringify(p.jsonForms) : null,
				elements: JSON.stringify(p.elements || []),
				canvas: p.canvas ? JSON.stringify(p.canvas) : null,
				collection: p.collection?.name ?? null,
				provenance: p.provenance ? JSON.stringify(p.provenance) : null,
			});
		}
	}

	return {
		saveDoc(d) {
			db.exec("SAVEPOINT maket_repository");
			try {
				saveDocInner(d);
				db.exec("RELEASE maket_repository");
			} catch (e) {
				db.exec("ROLLBACK TO maket_repository; RELEASE maket_repository");
				throw e;
			}
		},
		saveDocs(docs) {
			db.exec("SAVEPOINT maket_repository");
			try {
				for (const d of docs) saveDocInner(d);
				db.exec("RELEASE maket_repository");
			} catch (e) {
				db.exec("ROLLBACK TO maket_repository; RELEASE maket_repository");
				throw e;
			}
		},
		loadAll(options) {
			const rows = (
				options?.withoutItemDocuments
					? statements.docSelectAllButItems
					: statements.docSelectAll
			).all() as any[];
			return rows.map((row) => rowToDoc(row, statements.pageSelectByDoc));
		},
		loadOne(name) {
			const row = statements.docSelectOne.get({ name }) as any;
			if (!row) return null;
			return rowToDoc(row, statements.pageSelectByDoc);
		},
		loadById(id) {
			const row = db
				.prepare("SELECT * FROM documents WHERE id = ?")
				.get(id) as any;
			if (!row) return null;
			return rowToDoc(row, statements.pageSelectByDoc);
		},
		renameDoc(name, newName) {
			db.exec("SAVEPOINT maket_repository");
			try {
				db.exec("PRAGMA defer_foreign_keys = ON");
				statements.docRename.run({ name, new_name: newName });
				statements.pageRenameDoc.run({ name, new_name: newName });
				db.exec("RELEASE maket_repository");
			} catch (error) {
				db.exec("ROLLBACK TO maket_repository; RELEASE maket_repository");
				throw error;
			}
		},
		setDocumentPin(name, pinnedAt) {
			statements.docSetPin.run({ name, pinned_at: pinnedAt });
		},
		deleteDoc(name) {
			statements.docDelete.run({ name });
		},
		isEmpty() {
			const row = db
				.prepare("SELECT COUNT(*) as cnt FROM documents")
				.get() as any;
			return (row?.cnt ?? 0) === 0;
		},
		listTimestamps() {
			const rows = db
				.prepare("SELECT name, updated_at FROM documents")
				.all() as Array<{
				name: string;
				updated_at: string;
			}>;
			const map = new Map<string, string>();
			for (const row of rows) map.set(row.name, row.updated_at);
			return map;
		},
		listDocumentSummaries,
		...references,
	};
}

interface SummaryRow {
	id: string;
	name: string;
	category: string;
	data_model: Document["dataModel"];
	format: string | null;
	orientation: string | null;
	rating: string | null;
	charte: string | null;
	locked: string | null;
	email_draft_url: string | null;
	email_draft_role: string | null;
	workspace_type: string | null;
	pinned_at: string | null;
	updated_at: string;
}

interface PageGroupRow {
	doc_name: string;
	collection: string | null;
	count: number;
}

/**
 * The summary read of the document repository, on statements of its own that
 * name no page column but `doc_name` and `collection`.
 */
export function createDocumentSummaryReader(
	db: DatabaseSync,
): Synchronous<DocumentRepository>["listDocumentSummaries"] {
	const statements = {
		summaryDocuments: db.prepare(SUMMARY_DOCUMENTS_SQL),
		summaryPages: db.prepare(SUMMARY_PAGES_SQL),
	};
	return (options) =>
		documentSummaries(
			statements,
			options?.withStructuredWorkspaceDocuments === true,
		);
}

function documentSummaries(
	statements: { summaryDocuments: StatementSync; summaryPages: StatementSync },
	withStructuredWorkspaceDocuments: boolean,
): DocumentSummary[] {
	const groups = new Map<
		string,
		Array<{ collection: string | null; count: number }>
	>();
	for (const row of statements.summaryPages.all() as unknown as PageGroupRow[]) {
		const list = groups.get(row.doc_name) ?? [];
		list.push({ collection: row.collection, count: Number(row.count) });
		groups.set(row.doc_name, list);
	}
	const summaries: DocumentSummary[] = [];
	for (const row of statements.summaryDocuments.all() as unknown as SummaryRow[]) {
		if (
			!withStructuredWorkspaceDocuments &&
			ownedByStructuredWorkspace(row.workspace_type)
		)
			continue;
		summaries.push(
			createDocumentSummary({
				id: row.id,
				name: row.name,
				category: row.category,
				dataModel: row.data_model,
				format: jsonValue(row.format),
				orientation: jsonValue(row.orientation),
				rating: jsonValue(row.rating),
				charte: jsonValue(row.charte),
				locked: jsonValue(row.locked),
				emailDraftUrl: jsonValue(row.email_draft_url),
				emailDraftRole: jsonValue(row.email_draft_role),
				pinnedAt: row.pinned_at,
				updatedAt: row.updated_at,
				pages: groups.get(row.name) ?? [],
			}),
		);
	}
	return summaries;
}

function jsonValue(text: string | null): unknown {
	return text === null ? undefined : JSON.parse(text);
}

const NOT_ITEM_SQL =
	"json_extract(documents.meta, '$.structuredWorkspace.role') IS NOT 'item'";

const SUMMARY_DOCUMENTS_SQL = `
  SELECT id, name, category, data_model,
    canvas -> '$.format' AS format,
    canvas -> '$.orientation' AS orientation,
    meta -> '$.rating' AS rating,
    meta -> '$.charte' AS charte,
    meta -> '$.locked' AS locked,
    meta -> '$.emailDraftUrl' AS email_draft_url,
    meta -> '$.emailDraftRole' AS email_draft_role,
    json_type(meta, '$.structuredWorkspace') AS workspace_type,
    pinned_at, updated_at
  FROM documents
  WHERE ${NOT_ITEM_SQL}
  ORDER BY updated_at ASC, name ASC
`;

const SUMMARY_PAGES_SQL = `
  SELECT pages.doc_name AS doc_name, pages.collection AS collection, count(*) AS count
  FROM pages JOIN documents ON documents.name = pages.doc_name
  WHERE ${NOT_ITEM_SQL}
  GROUP BY pages.doc_name, pages.collection
`;

// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
// SQLite repository setup owns the prepared-statement catalog for this persistence adapter.
function prepareDocumentStatements(db: DatabaseSync): {
	docUpsert: StatementSync;
	docSelectAll: StatementSync;
	docSelectAllButItems: StatementSync;
	docSelectOne: StatementSync;
	docDelete: StatementSync;
	docRename: StatementSync;
	docSetPin: StatementSync;
	pageUpsert: StatementSync;
	pageDeleteByDoc: StatementSync;
	pageRenameDoc: StatementSync;
	pageSelectByDoc: StatementSync;
} {
	return {
		docUpsert: db.prepare(DOC_UPSERT_SQL),
		docSelectAll: db.prepare(
			"SELECT * FROM documents ORDER BY updated_at ASC, name ASC",
		),
		docSelectAllButItems: db.prepare(
			"SELECT * FROM documents WHERE json_extract(meta, '$.structuredWorkspace.role') IS NOT 'item' ORDER BY updated_at ASC, name ASC",
		),
		docSelectOne: db.prepare("SELECT * FROM documents WHERE name = $name"),
		docDelete: db.prepare("DELETE FROM documents WHERE name = $name"),
		docRename: db.prepare(
			`UPDATE documents SET name = $new_name, updated_at = ${NEXT_DOCUMENT_UPDATED_AT_SQL} WHERE name = $name`,
		),
		docSetPin: db.prepare(
			"UPDATE documents SET pinned_at = $pinned_at WHERE name = $name",
		),
		pageUpsert: db.prepare(PAGE_UPSERT_SQL),
		pageDeleteByDoc: db.prepare("DELETE FROM pages WHERE doc_name = $doc_name"),
		pageRenameDoc: db.prepare(
			"UPDATE pages SET doc_name = $new_name WHERE doc_name = $name",
		),
		pageSelectByDoc: db.prepare(
			"SELECT * FROM pages WHERE doc_name = $doc_name ORDER BY idx ASC",
		),
	};
}

function rowToDoc(row: any, pageSelectByDoc: StatementSync): Document {
	const pageRows = pageSelectByDoc.all({ doc_name: row.name }) as any[];
	const pages: Page[] = pageRows.map((pr) => ({
		id: pr.id || crypto.randomUUID(),
		name: pr.name,
		html: pr.html || undefined,
		jsonForms: pr.json_forms ? JSON.parse(pr.json_forms) : undefined,
		elements: JSON.parse(pr.elements || "[]"),
		canvas: pr.canvas ? JSON.parse(pr.canvas) : undefined,
		collection: pr.collection ? { name: pr.collection } : undefined,
		provenance: pr.provenance ? JSON.parse(pr.provenance) : undefined,
	}));
	if (pages.length === 0) {
		pages.push({ id: crypto.randomUUID(), name: "Page 1", elements: [] });
	}
	return createDocument({
		id: row.id || crypto.randomUUID(),
		name: row.name,
		category: row.category || "general",
		dataModel: row.data_model || "static",
		canvas: JSON.parse(row.canvas),
		meta: JSON.parse(row.meta) || {},
		pages,
		activePage: row.active_page || 0,
		nextId: row.next_id,
		pinnedAt: row.pinned_at ?? null,
	});
}
