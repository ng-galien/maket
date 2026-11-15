import type {
	DocumentStateData,
	DocumentStateRevision,
	DocumentStateSchema,
} from "@maket/shared";

export interface StoredDocumentState {
	documentId: string;
	schema: DocumentStateSchema;
	createdAt: string;
	/** Previous revisions kept besides the current one; null keeps them all. */
	retention: number | null;
}

export interface DocumentStateRepository {
	initializeDocumentState(
		documentId: string,
		schema: DocumentStateSchema,
		data: DocumentStateData,
	): Promise<DocumentStateRevision>;
	loadDocumentState(documentId: string): Promise<StoredDocumentState | null>;
	loadCurrentDocumentState(
		documentId: string,
	): Promise<DocumentStateRevision | null>;
	/** Number of the current revision, without reading its schema or data. */
	loadCurrentDocumentStateRevisionNumber(
		documentId: string,
	): Promise<number | null>;
	loadDocumentStateRevision(
		documentId: string,
		revision: number,
	): Promise<DocumentStateRevision | null>;
	loadDocumentStateHistory(
		documentId: string,
	): Promise<DocumentStateRevision[]>;
	appendDocumentStateRevision(
		documentId: string,
		expectedRevision: number,
		data: DocumentStateData,
	): Promise<DocumentStateRevision>;
	replaceDocumentStateSchema(
		documentId: string,
		expectedRevision: number,
		schema: DocumentStateSchema,
		data: DocumentStateData,
	): Promise<DocumentStateRevision>;
	/**
	 * Make the state a mirror of a source: one revision numbered `revision`
	 * holding `schema` and `data`, every other revision dropped; creates the
	 * state when the document has none.
	 */
	mirrorDocumentState(
		documentId: string,
		revision: number,
		schema: DocumentStateSchema,
		data: DocumentStateData,
	): Promise<DocumentStateRevision>;
	/** Store the retention and prune revisions beyond it in one transaction. */
	setDocumentStateRetention(
		documentId: string,
		retention: number | null,
	): Promise<DocumentStateRetentionChange>;
}

export interface DocumentStateRetentionChange {
	state: StoredDocumentState;
	/** Number of revisions deleted by this change. */
	pruned: number;
}
