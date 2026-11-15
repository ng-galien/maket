import type { CollectionCursorMode } from "@maket/shared";

export interface CollectionCursorRecord {
	documentId: string;
	pageId: string;
	collection: string;
	mode: CollectionCursorMode;
	memberId: string | null;
}

export interface CollectionCursorRepository {
	loadAllCollectionCursors(): Promise<CollectionCursorRecord[]>;
	saveCollectionCursor(cursor: CollectionCursorRecord): Promise<void>;
	deleteCollectionCursor(documentId: string, pageId: string): Promise<void>;
}
