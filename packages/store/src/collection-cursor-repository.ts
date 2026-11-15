import type { CollectionCursorMode } from "@maket/shared";

export interface CollectionCursorRecord {
	documentId: string;
	pageId: string;
	collection: string;
	mode: CollectionCursorMode;
	memberId: string | null;
}

export interface CollectionCursorRepository {
	loadAllCollectionCursors(): CollectionCursorRecord[];
	saveCollectionCursor(cursor: CollectionCursorRecord): void;
	deleteCollectionCursor(documentId: string, pageId: string): void;
}
