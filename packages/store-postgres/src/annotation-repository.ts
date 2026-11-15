import { MessageError, type PendingMessage } from "@maket/shared";
import type { AnnotationRepository } from "@maket/store";
import type { Implementation } from "./implementation.js";
import type { TenantScope } from "./session.js";

interface AnnotationRow {
	id: string;
	doc_name: string | null;
	page_index: number | null;
	element_id: string | null;
	type: string;
	text: string | null;
	file: string | null;
	position: string | null;
	ts: number;
	edited_at: number | null;
}

export function createAnnotationRepository(
	scope: TenantScope,
): Implementation<AnnotationRepository> {
	const sql = {
		document: `SELECT id FROM maket.documents WHERE ${scope.is()} AND name = $2`,
		upsert: `
      INSERT INTO maket.annotations
        (tenant_id, id, document_id, page_index, element_id, type, text, file, position, ts)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      ON CONFLICT (tenant_id, id) DO UPDATE SET
        document_id = excluded.document_id,
        page_index  = excluded.page_index,
        element_id  = excluded.element_id,
        type        = excluded.type,
        text        = excluded.text,
        file        = excluded.file,
        position    = excluded.position,
        ts          = excluded.ts`,
		all: `
      SELECT a.id, d.name AS doc_name, a.page_index, a.element_id,
        a.type, a.text, a.file, a.position, a.ts, a.edited_at
      FROM maket.annotations a
      LEFT JOIN maket.documents d ON d.tenant_id = a.tenant_id AND d.id = a.document_id
      WHERE ${scope.is("a")}
      ORDER BY a.created_at ASC, a.id ASC`,
		remove: `DELETE FROM maket.annotations WHERE ${scope.is()} AND id = $2`,
		updateText: `UPDATE maket.annotations SET text = $3, edited_at = $4
      WHERE ${scope.is()} AND id = $2`,
	};
	return {
		async saveAnnotation(db, annotation) {
			let documentId: string | null = null;
			if (annotation.docName) {
				const row = await db.row<{ id: string }>(sql.document, [
					annotation.docName,
				]);
				if (!row)
					throw new MessageError(
						`Document "${annotation.docName}" not found.`,
						"msg_document_not_found",
						{ name: annotation.docName },
					);
				documentId = row.id;
			}
			await db.run(sql.upsert, [
				annotation.id,
				documentId,
				annotation.pageIndex ?? null,
				annotation.elementId ?? null,
				annotation.type ?? "note",
				annotation.text ?? null,
				annotation.file ?? null,
				annotation.position ?? null,
				annotation.ts ?? Date.now(),
			]);
			return documentId;
		},
		async loadAnnotations(db) {
			return (await db.rows<AnnotationRow>(sql.all)).map(annotationFromRow);
		},
		async updateAnnotationText(db, id, text, editedAt) {
			return (await db.run(sql.updateText, [id, text, editedAt])) > 0;
		},
		async deleteAnnotations(db, ids) {
			const matched: string[] = [];
			for (const id of ids)
				if ((await db.run(sql.remove, [id])) > 0) matched.push(id);
			return matched;
		},
	};
}

function annotationFromRow(row: AnnotationRow): PendingMessage {
	return {
		id: String(row.id),
		...(row.doc_name ? { docName: String(row.doc_name) } : {}),
		...(row.page_index != null ? { pageIndex: Number(row.page_index) } : {}),
		...(row.element_id ? { elementId: String(row.element_id) } : {}),
		type: String(row.type),
		...(row.text != null ? { text: String(row.text) } : {}),
		...(row.file != null ? { file: String(row.file) } : {}),
		...(row.position != null ? { position: String(row.position) } : {}),
		ts: Number(row.ts),
		...(row.edited_at != null
			? { edited: true, editedAt: Number(row.edited_at) }
			: {}),
	};
}
