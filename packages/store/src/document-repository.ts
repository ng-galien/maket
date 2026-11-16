import type { Document } from "./document.js";
import type {
	DocumentSummary,
	DocumentSummaryOptions,
} from "./document-summary.js";

export interface DocumentRepository {
	saveDoc(d: Document): Promise<void>;
	saveDocs(docs: Document[]): Promise<void>;
	/** Every document, or every document but the Structured Workspace item
	 * documents, which are loaded on demand. */
	loadAll(options?: { withoutItemDocuments?: boolean }): Promise<Document[]>;
	loadOne(name: string): Promise<Document | null>;
	loadById(id: string): Promise<Document | null>;
	renameDoc(name: string, newName: string): Promise<void>;
	/** Write only the pin timestamp; the document revision is unchanged. */
	setDocumentPin(name: string, pinnedAt: string | null): Promise<void>;
	deleteDoc(name: string): Promise<void>;
	isEmpty(): Promise<boolean>;
	listTimestamps(): Promise<Map<string, string>>;
	/**
	 * The summary of every stored document but the Structured Workspace item
	 * documents, read without the HTML nor the elements of any page, by last
	 * save then name. Documents of a Structured Workspace are listed only
	 * when asked.
	 */
	listDocumentSummaries(
		options?: DocumentSummaryOptions,
	): Promise<DocumentSummary[]>;
}
