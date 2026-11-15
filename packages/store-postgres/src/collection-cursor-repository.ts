import type {
	CollectionCursorRecord,
	CollectionCursorRepository,
} from "@maket/store";
import type { Implementation } from "./implementation.js";
import { NOW_MILLISECONDS, type TenantScope } from "./session.js";

export function createCollectionCursorRepository(
	scope: TenantScope,
): Implementation<CollectionCursorRepository> {
	const all = `
    SELECT document_id AS "documentId", page_id AS "pageId", collection, mode,
      member_id AS "memberId"
    FROM maket.collection_cursors WHERE ${scope.is()}
    ORDER BY document_id ASC, page_id ASC`;
	const save = `
    INSERT INTO maket.collection_cursors
      (tenant_id, document_id, page_id, collection, mode, member_id, updated_at)
    VALUES ($1, $2, $3, $4, $5, $6, ${NOW_MILLISECONDS})
    ON CONFLICT (tenant_id, document_id, page_id) DO UPDATE SET
      collection = excluded.collection,
      mode       = excluded.mode,
      member_id  = excluded.member_id,
      updated_at = excluded.updated_at`;
	const remove = `DELETE FROM maket.collection_cursors
    WHERE ${scope.is()} AND document_id = $2 AND page_id = $3`;
	return {
		async loadAllCollectionCursors(db) {
			return await db.rows<CollectionCursorRecord>(all);
		},
		async saveCollectionCursor(db, cursor) {
			await db.run(save, [
				cursor.documentId,
				cursor.pageId,
				cursor.collection,
				cursor.mode,
				cursor.memberId,
			]);
		},
		async deleteCollectionCursor(db, documentId, pageId) {
			await db.run(remove, [documentId, pageId]);
		},
	};
}
