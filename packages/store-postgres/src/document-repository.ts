import crypto from "node:crypto";
import {
	createDocument,
	type Document,
	type DocumentRepository,
	type Page,
} from "@maket/store";
import type { Implementation } from "./implementation.js";
import {
	milliseconds,
	NEXT_DOCUMENT_UPDATED_AT,
	NOW_MILLISECONDS,
	type Session,
	type TenantScope,
} from "./session.js";

interface DocumentRow {
	name: string;
	id: string;
	category: string;
	data_model: Document["dataModel"];
	canvas: Document["canvas"];
	meta: Document["meta"];
	active_page: number;
	next_id: number;
	pinned_at: string | null;
}

interface PageRow {
	id: string;
	name: string;
	html: string | null;
	json_forms: Page["jsonForms"] | null;
	elements: unknown[] | null;
	canvas: Page["canvas"] | null;
	collection: string | null;
	provenance: Page["provenance"] | null;
}

const DOCUMENT_COLUMNS =
	"name, id, category, data_model, canvas, meta, active_page, next_id, pinned_at";

export function createDocumentRepository(
	scope: TenantScope,
): Implementation<DocumentRepository> {
	const sql = documentStatements(scope);

	async function saveOne(db: Session, d: Document): Promise<void> {
		await db.run(sql.upsert, [
			d.name,
			d.id,
			d.category || "general",
			d.dataModel,
			JSON.stringify(d.canvas),
			JSON.stringify(d.meta || {}),
			d.activePage,
			d.nextId,
			d.pinnedAt ?? null,
		]);
		await db.run(sql.deletePages, [d.name]);
		for (let index = 0; index < d.pages.length; index++) {
			const page = d.pages[index];
			if (!page) continue;
			await db.run(sql.insertPage, [
				d.name,
				index,
				page.id,
				page.name || `Page ${index + 1}`,
				page.html || null,
				page.jsonForms ? JSON.stringify(page.jsonForms) : null,
				JSON.stringify(page.elements || []),
				page.canvas ? JSON.stringify(page.canvas) : null,
				page.collection?.name ?? null,
				page.provenance ? JSON.stringify(page.provenance) : null,
			]);
		}
	}

	async function withPages(db: Session, row: DocumentRow): Promise<Document> {
		return documentFromRows(row, await db.rows<PageRow>(sql.pages, [row.name]));
	}

	return {
		async saveDoc(db, d) {
			await saveOne(db, d);
		},
		async saveDocs(db, docs) {
			for (const d of docs) await saveOne(db, d);
		},
		async loadAll(db, options) {
			const rows = await db.rows<DocumentRow>(
				options?.withoutItemDocuments ? sql.allButItems : sql.all,
			);
			const documents: Document[] = [];
			for (const row of rows) documents.push(await withPages(db, row));
			return documents;
		},
		async loadOne(db, name) {
			const row = await db.row<DocumentRow>(sql.byName, [name]);
			return row ? await withPages(db, row) : null;
		},
		async loadById(db, id) {
			const row = await db.row<DocumentRow>(sql.byId, [id]);
			return row ? await withPages(db, row) : null;
		},
		async renameDoc(db, name, newName) {
			await db.exec("SET CONSTRAINTS ALL DEFERRED");
			await db.run(sql.rename, [name, newName]);
			await db.run(sql.renamePages, [name, newName]);
		},
		async setDocumentPin(db, name, pinnedAt) {
			await db.run(sql.pin, [name, pinnedAt]);
		},
		async deleteDoc(db, name) {
			await db.run(sql.delete, [name]);
		},
		async isEmpty(db) {
			const row = await db.row<{ count: string }>(sql.count);
			return Number(row?.count ?? 0) === 0;
		},
		async listTimestamps(db) {
			const rows = await db.rows<{ name: string; updated_at: string }>(
				sql.timestamps,
			);
			return new Map(rows.map((row) => [row.name, row.updated_at]));
		},
	};
}

// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
// The statement catalog of the PostgreSQL document repository.
function documentStatements(scope: TenantScope) {
	const order = "ORDER BY updated_at ASC, name ASC";
	return {
		upsert: `
      INSERT INTO maket.documents AS documents
        (tenant_id, ${DOCUMENT_COLUMNS}, created_at, updated_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
        date_trunc('second', statement_timestamp()), ${NOW_MILLISECONDS})
      ON CONFLICT (tenant_id, name) DO UPDATE SET
        id          = coalesce(excluded.id, documents.id),
        category    = excluded.category,
        data_model  = excluded.data_model,
        canvas      = excluded.canvas,
        meta        = excluded.meta,
        active_page = excluded.active_page,
        next_id     = excluded.next_id,
        pinned_at   = excluded.pinned_at,
        updated_at  = ${NEXT_DOCUMENT_UPDATED_AT}`,
		deletePages: `DELETE FROM maket.pages WHERE ${scope.is()} AND doc_name = $2`,
		insertPage: `
      INSERT INTO maket.pages
        (tenant_id, doc_name, idx, id, name, html, json_forms, elements, canvas, collection, provenance)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
		all: `SELECT ${DOCUMENT_COLUMNS} FROM maket.documents WHERE ${scope.is()} ${order}`,
		allButItems: `SELECT ${DOCUMENT_COLUMNS} FROM maket.documents
      WHERE ${scope.is()} AND (meta #>> '{structuredWorkspace,role}') IS DISTINCT FROM 'item'
      ${order}`,
		byName: `SELECT ${DOCUMENT_COLUMNS} FROM maket.documents WHERE ${scope.is()} AND name = $2`,
		byId: `SELECT ${DOCUMENT_COLUMNS} FROM maket.documents WHERE ${scope.is()} AND id = $2`,
		pages: `SELECT id, name, html, json_forms, elements, canvas, collection, provenance
      FROM maket.pages WHERE ${scope.is()} AND doc_name = $2 ORDER BY idx ASC`,
		rename: `UPDATE maket.documents AS documents
      SET name = $3, updated_at = ${NEXT_DOCUMENT_UPDATED_AT}
      WHERE ${scope.is("documents")} AND name = $2`,
		renamePages: `UPDATE maket.pages SET doc_name = $3 WHERE ${scope.is()} AND doc_name = $2`,
		pin: `UPDATE maket.documents SET pinned_at = $3 WHERE ${scope.is()} AND name = $2`,
		delete: `DELETE FROM maket.documents WHERE ${scope.is()} AND name = $2`,
		count: `SELECT count(*) AS count FROM maket.documents WHERE ${scope.is()}`,
		timestamps: `SELECT name, ${milliseconds("updated_at")} AS updated_at
      FROM maket.documents WHERE ${scope.is()}`,
	};
}

function documentFromRows(row: DocumentRow, pageRows: PageRow[]): Document {
	const pages: Page[] = pageRows.map((page) => ({
		id: page.id || crypto.randomUUID(),
		name: page.name,
		html: page.html || undefined,
		jsonForms: page.json_forms ?? undefined,
		elements: page.elements ?? [],
		canvas: page.canvas ?? undefined,
		collection: page.collection ? { name: page.collection } : undefined,
		provenance: page.provenance ?? undefined,
	}));
	if (pages.length === 0)
		pages.push({ id: crypto.randomUUID(), name: "Page 1", elements: [] });
	return createDocument({
		id: row.id || crypto.randomUUID(),
		name: row.name,
		category: row.category || "general",
		dataModel: row.data_model || "static",
		canvas: row.canvas,
		meta: row.meta || {},
		pages,
		activePage: Number(row.active_page) || 0,
		nextId: Number(row.next_id),
		pinnedAt: row.pinned_at ?? null,
	});
}
