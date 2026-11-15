import {
	milliseconds,
	NOW_MILLISECONDS,
	seconds,
	type TenantScope,
} from "./session.js";

const WORKSPACE_COLUMNS = `id, name, description, data_schema, representation_schema, data_source,
  revision, ${seconds("created_at")} AS created_at, ${milliseconds("updated_at")} AS updated_at`;
const ITEM_COLUMNS =
	"id, sequence, collection_id, binding_id, document_id, document_name, data::text AS data, revision";
const LOCKED = `(CASE json_typeof(document.meta -> 'locked')
  WHEN 'boolean' THEN (document.meta ->> 'locked') = 'true'
  WHEN 'number' THEN (document.meta ->> 'locked')::numeric = 1
  ELSE false END)`;
const OWNER = "document.meta #>> '{structuredWorkspace,workspaceId}'";

// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
// The statement catalog of the PostgreSQL Structured Workspace repository.
export function workspaceStatements(scope: TenantScope) {
	const items = `FROM maket.structured_workspace_items WHERE ${scope.is()}`;
	return {
		workspaceInsert: `
      INSERT INTO maket.structured_workspaces
        (tenant_id, id, name, description, data_schema, representation_schema, data_source, revision)
      VALUES ($1, $2, $3, $4, $5, $6, $7, 1)`,
		workspaceSelectOne: `SELECT ${WORKSPACE_COLUMNS} FROM maket.structured_workspaces
      WHERE ${scope.is()} AND (id = $2 OR name = $2) ORDER BY (id = $2) DESC LIMIT 1`,
		workspaceSelectAll: `SELECT ${WORKSPACE_COLUMNS} FROM maket.structured_workspaces
      WHERE ${scope.is()} ORDER BY updated_at ASC, id ASC`,
		workspaceUpdate: `
      UPDATE maket.structured_workspaces
      SET data_source = $4, data_schema = $5, representation_schema = $6,
        revision = revision + 1, updated_at = ${NOW_MILLISECONDS}
      WHERE ${scope.is()} AND id = $2 AND revision = $3`,
		workspaceRename: `
      UPDATE maket.structured_workspaces
      SET name = $3, revision = revision + 1, updated_at = ${NOW_MILLISECONDS}
      WHERE ${scope.is()} AND id = $2 AND revision = $4`,
		workspaceDelete: `DELETE FROM maket.structured_workspaces WHERE ${scope.is()} AND id = $2`,
		ownedDocumentsSelect: `SELECT id, name FROM maket.documents AS document
      WHERE ${scope.is("document")} AND ${OWNER} = $2 ORDER BY name ASC`,
		ownedDocumentsMove: `UPDATE maket.documents AS document SET category = $3
      WHERE ${scope.is("document")} AND ${OWNER} = $2`,
		ownedDocumentsDelete: `DELETE FROM maket.documents AS document
      WHERE ${scope.is("document")} AND ${OWNER} = $2`,
		documentSelectById: `SELECT id, name FROM maket.documents WHERE ${scope.is()} AND id = $2`,
		documentSelectByName: `SELECT id, name FROM maket.documents WHERE ${scope.is()} AND name = $2`,
		documentRenameById: `UPDATE maket.documents SET name = $3 WHERE ${scope.is()} AND id = $2`,
		pageRenameDocument: `UPDATE maket.pages SET doc_name = $3 WHERE ${scope.is()} AND doc_name = $2`,
		itemInsert: `
      INSERT INTO maket.structured_workspace_items
        (tenant_id, workspace_id, id, sequence, collection_id, binding_id, document_id,
         document_name, data, query_index, revision)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
		itemCounts: `SELECT collection_id, count(*) AS count ${items} AND workspace_id = $2
      GROUP BY collection_id`,
		itemsOpened: `
      SELECT id, sequence, collection_id, binding_id, document_id, document_name, pinned_at,
        locked, owner_workspace, owner_item
      FROM (
        SELECT item.id, item.sequence, item.collection_id, item.binding_id,
          item.document_id, item.document_name, document.pinned_at,
          ${LOCKED} AS locked,
          ${OWNER} AS owner_workspace,
          document.meta #>> '{structuredWorkspace,itemId}' AS owner_item
        FROM maket.structured_workspace_items AS item
        JOIN maket.documents AS document
          ON document.tenant_id = item.tenant_id AND document.id = item.document_id
        WHERE ${scope.is("item")} AND item.workspace_id = $2
        UNION ALL
        SELECT document.meta #>> '{structuredWorkspace,itemId}', 0,
          document.meta #>> '{structuredWorkspace,collectionId}',
          document.meta #>> '{structuredWorkspace,bindingId}',
          document.id, document.name, document.pinned_at,
          ${LOCKED},
          ${OWNER},
          document.meta #>> '{structuredWorkspace,itemId}'
        FROM maket.documents AS document
        JOIN maket.structured_workspaces AS workspace
          ON workspace.tenant_id = document.tenant_id AND workspace.id = ${OWNER}
        WHERE ${scope.is("document")} AND workspace.id = $2
          AND workspace.data_source ->> 'kind' = 'http'
          AND document.meta #>> '{structuredWorkspace,role}' = 'item'
      ) AS opened
      ORDER BY collection_id COLLATE "C" ASC, sequence ASC, document_id ASC`,
		itemNameConflicts: `
      SELECT item.id, item.sequence, item.collection_id, item.binding_id,
        item.document_id, item.document_name, document.name AS holder
      FROM maket.structured_workspace_items AS item
      JOIN maket.documents AS document
        ON document.tenant_id = item.tenant_id
        AND document.name = item.document_name AND document.id <> item.document_id
      WHERE ${scope.is("item")} AND item.workspace_id = $2
      ORDER BY item.collection_id ASC, item.sequence ASC`,
		lockedDocument: `SELECT document.name FROM maket.documents AS document
      WHERE ${scope.is("document")} AND ${OWNER} = $2 AND ${LOCKED}
      ORDER BY document.name ASC LIMIT 1`,
		itemSelectOne: `SELECT ${ITEM_COLUMNS} ${items} AND workspace_id = $2 AND id = $3`,
		itemSelectByDocumentName: `SELECT workspace_id, ${ITEM_COLUMNS} ${items}
      AND document_name = $2 ORDER BY workspace_id ASC LIMIT 1`,
		itemNextSequence: `
      INSERT INTO maket.structured_workspace_sequences AS sequences
        (tenant_id, workspace_id, collection_id, last)
      VALUES ($1, $2, $3, 1)
      ON CONFLICT (tenant_id, workspace_id, collection_id)
        DO UPDATE SET last = sequences.last + 1
      RETURNING last`,
		itemUpdate: `
      UPDATE maket.structured_workspace_items
      SET data = $5, query_index = $6, revision = revision + 1
      WHERE ${scope.is()} AND workspace_id = $2 AND id = $3 AND revision = $4`,
		itemDelete: `
      DELETE FROM maket.structured_workspace_items
      WHERE ${scope.is()} AND workspace_id = $2 AND id = $3
        AND ($4::bigint IS NULL OR revision = $4::bigint)`,
	};
}
