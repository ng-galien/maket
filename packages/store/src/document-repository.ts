import type { Document } from "./document.js";

export interface DocumentRepository {
	saveDoc(d: Document): void;
	saveDocs(docs: Document[]): void;
	/** Every document, or every document but the Structured Workspace item
	 * documents, which are loaded on demand. */
	loadAll(options?: { withoutItemDocuments?: boolean }): Document[];
	loadOne(name: string): Document | null;
	loadById(id: string): Document | null;
	renameDoc(name: string, newName: string): void;
	/** Write only the pin timestamp; the document revision is unchanged. */
	setDocumentPin(name: string, pinnedAt: string | null): void;
	deleteDoc(name: string): void;
	isEmpty(): boolean;
	listTimestamps(): Map<string, string>;
}
