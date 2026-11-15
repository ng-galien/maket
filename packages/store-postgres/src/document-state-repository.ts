import type {
	DocumentStateData,
	DocumentStateRevision,
	DocumentStateSchema,
} from "@maket/shared";
import { MessageError } from "@maket/shared";
import type {
	DocumentStateRepository,
	StoredDocumentState,
} from "@maket/store";
import type { Implementation } from "./implementation.js";
import {
	NEXT_DOCUMENT_UPDATED_AT,
	type Session,
	seconds,
	type TenantScope,
} from "./session.js";

interface StateRow {
	document_id: string;
	schema: DocumentStateSchema;
	created_at: string;
	revision_retention: string | null;
}

interface RevisionRow {
	document_id: string;
	revision: string;
	schema: DocumentStateSchema;
	data: DocumentStateData;
	created_at: string;
}

const REVISION_COLUMNS = `document_id, revision, schema, data, ${seconds("created_at")} AS created_at`;

// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
// The statement catalog of the PostgreSQL document state repository.
function statements(scope: TenantScope) {
	const revisions = `FROM maket.document_state_revisions WHERE ${scope.is()} AND document_id = $2`;
	return {
		stateInsert:
			"INSERT INTO maket.document_states (tenant_id, document_id, schema) VALUES ($1, $2, $3)",
		stateSelect: `SELECT document_id, schema, ${seconds("created_at")} AS created_at, revision_retention
      FROM maket.document_states WHERE ${scope.is()} AND document_id = $2`,
		stateLock: `SELECT revision_retention FROM maket.document_states
      WHERE ${scope.is()} AND document_id = $2 FOR UPDATE`,
		stateUpdate: `UPDATE maket.document_states SET schema = $3 WHERE ${scope.is()} AND document_id = $2`,
		stateRetentionUpdate: `UPDATE maket.document_states SET revision_retention = $3
      WHERE ${scope.is()} AND document_id = $2`,
		stateUpsert: `INSERT INTO maket.document_states (tenant_id, document_id, schema) VALUES ($1, $2, $3)
      ON CONFLICT (tenant_id, document_id) DO UPDATE SET schema = excluded.schema`,
		revisionInsert: `INSERT INTO maket.document_state_revisions (tenant_id, document_id, revision, schema, data)
      VALUES ($1, $2, $3, $4, $5)`,
		revisionDeleteAll: `DELETE ${revisions}`,
		revisionPrune: `DELETE ${revisions} AND revision < $3`,
		revisionSelect: `SELECT ${REVISION_COLUMNS} ${revisions} AND revision = $3`,
		revisionSelectCurrent: `SELECT ${REVISION_COLUMNS} ${revisions} ORDER BY revision DESC LIMIT 1`,
		revisionNumberSelectCurrent: `SELECT revision ${revisions} ORDER BY revision DESC LIMIT 1`,
		revisionSelectAll: `SELECT ${REVISION_COLUMNS} ${revisions} ORDER BY revision DESC`,
		documentMarkState: `UPDATE maket.documents AS documents
      SET data_model = 'state', updated_at = ${NEXT_DOCUMENT_UPDATED_AT}
      WHERE ${scope.is("documents")} AND id = $2`,
		documentTouch: `UPDATE maket.documents AS documents SET updated_at = ${NEXT_DOCUMENT_UPDATED_AT}
      WHERE ${scope.is("documents")} AND id = $2`,
	};
}

type Statements = ReturnType<typeof statements>;

export function createDocumentStateRepository(
	scope: TenantScope,
): Implementation<DocumentStateRepository> {
	const sql = statements(scope);
	const revisionAt = async (
		db: Session,
		documentId: string,
		revision: number,
	) =>
		requiredRevision(
			await db.row<RevisionRow>(sql.revisionSelect, [documentId, revision]),
		);
	return {
		async initializeDocumentState(db, documentId, schema, data) {
			await db.run(sql.stateInsert, [documentId, JSON.stringify(schema)]);
			await db.run(sql.revisionInsert, [
				documentId,
				1,
				JSON.stringify(schema),
				JSON.stringify(data),
			]);
			await db.run(sql.documentMarkState, [documentId]);
			return await revisionAt(db, documentId, 1);
		},
		async loadDocumentState(db, documentId) {
			const row = await db.row<StateRow>(sql.stateSelect, [documentId]);
			return row ? stateFromRow(row) : null;
		},
		async loadCurrentDocumentState(db, documentId) {
			const row = await db.row<RevisionRow>(sql.revisionSelectCurrent, [
				documentId,
			]);
			return row ? revisionFromRow(row) : null;
		},
		async loadCurrentDocumentStateRevisionNumber(db, documentId) {
			const row = await db.row<{ revision: string }>(
				sql.revisionNumberSelectCurrent,
				[documentId],
			);
			return row ? Number(row.revision) : null;
		},
		async loadDocumentStateRevision(db, documentId, revision) {
			const row = await db.row<RevisionRow>(sql.revisionSelect, [
				documentId,
				revision,
			]);
			return row ? revisionFromRow(row) : null;
		},
		async loadDocumentStateHistory(db, documentId) {
			return (
				await db.rows<RevisionRow>(sql.revisionSelectAll, [documentId])
			).map(revisionFromRow);
		},
		async appendDocumentStateRevision(db, documentId, expectedRevision, data) {
			const current = await lockedCurrent(db, sql, documentId);
			if (current.revision !== expectedRevision)
				throw new MessageError(
					`Document state revision conflict: expected ${expectedRevision}, current ${current.revision}.`,
					"msg_state_revision_conflict",
					{ expected: expectedRevision, current: current.revision },
				);
			const next = current.revision + 1;
			await db.run(sql.revisionInsert, [
				documentId,
				next,
				JSON.stringify(current.schema),
				JSON.stringify(data),
			]);
			await prune(db, sql, documentId, next);
			await db.run(sql.documentTouch, [documentId]);
			return await revisionAt(db, documentId, next);
		},
		async replaceDocumentStateSchema(
			db,
			documentId,
			expectedRevision,
			schema,
			data,
		) {
			const current = await lockedCurrent(db, sql, documentId);
			if (current.revision !== expectedRevision)
				throw new Error(
					`Document state revision conflict: expected ${expectedRevision}, current ${current.revision}.`,
				);
			const next = current.revision + 1;
			await db.run(sql.stateUpdate, [documentId, JSON.stringify(schema)]);
			await db.run(sql.revisionInsert, [
				documentId,
				next,
				JSON.stringify(schema),
				JSON.stringify(data),
			]);
			await prune(db, sql, documentId, next);
			await db.run(sql.documentTouch, [documentId]);
			return await revisionAt(db, documentId, next);
		},
		async mirrorDocumentState(db, documentId, revision, schema, data) {
			const text = JSON.stringify(schema);
			await db.run(sql.stateUpsert, [documentId, text]);
			await db.run(sql.revisionDeleteAll, [documentId]);
			await db.run(sql.revisionInsert, [
				documentId,
				revision,
				text,
				JSON.stringify(data),
			]);
			await db.run(sql.documentMarkState, [documentId]);
			return await revisionAt(db, documentId, revision);
		},
		async setDocumentStateRetention(db, documentId, retention) {
			const current = await lockedCurrent(db, sql, documentId);
			await db.run(sql.stateRetentionUpdate, [documentId, retention]);
			const pruned = await prune(db, sql, documentId, current.revision);
			const state = await db.row<StateRow>(sql.stateSelect, [documentId]);
			if (!state)
				throw new Error(`Document state not found for id "${documentId}".`);
			return { state: stateFromRow(state), pruned };
		},
	};
}

/** The current revision, after taking the state row so that a crossed call
 * on another connection waits and then reads the revision this one writes. */
async function lockedCurrent(
	db: Session,
	sql: Statements,
	documentId: string,
): Promise<DocumentStateRevision> {
	await db.row(sql.stateLock, [documentId]);
	const row = await db.row<RevisionRow>(sql.revisionSelectCurrent, [
		documentId,
	]);
	if (!row) throw new Error(`Document state not found for id "${documentId}".`);
	return revisionFromRow(row);
}

async function prune(
	db: Session,
	sql: Statements,
	documentId: string,
	currentRevision: number,
): Promise<number> {
	const row = await db.row<{ revision_retention: string | null }>(
		sql.stateLock,
		[documentId],
	);
	if (row?.revision_retention == null) return 0;
	return await db.run(sql.revisionPrune, [
		documentId,
		currentRevision - Number(row.revision_retention),
	]);
}

function stateFromRow(row: StateRow): StoredDocumentState {
	return {
		documentId: row.document_id,
		schema: row.schema,
		createdAt: row.created_at,
		retention:
			row.revision_retention === null ? null : Number(row.revision_retention),
	};
}

function revisionFromRow(row: RevisionRow): DocumentStateRevision {
	return {
		documentId: row.document_id,
		revision: Number(row.revision),
		schema: row.schema,
		data: row.data,
		createdAt: row.created_at,
	};
}

function requiredRevision(row: RevisionRow | undefined): DocumentStateRevision {
	if (!row) throw new Error("Document state revision was not persisted.");
	return revisionFromRow(row);
}
