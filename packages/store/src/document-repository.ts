import type { Document } from "./document.js";
import type {
	DocumentCategoryMove,
	DocumentReference,
	PageCollectionBinding,
	PageLocation,
	StructuredWorkspaceDocumentFilter,
} from "./document-reference.js";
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
	/** Every stored document whose charte is `charte`, item documents
	 * included, by last save then name; no page is read. */
	listDocumentsByCharte(charte: string): Promise<DocumentReference[]>;
	/** The documents a Structured Workspace owns, by last save then name;
	 * no page is read. */
	listStructuredWorkspaceDocuments(
		workspaceId: string,
		filter?: StructuredWorkspaceDocumentFilter,
	): Promise<DocumentReference[]>;
	/** The documents named or identified by one of `keys`, by last save then
	 * name; no page is read. */
	loadDocumentReferences(keys: {
		ids?: readonly string[];
		names?: readonly string[];
	}): Promise<DocumentReference[]>;
	/** Every page bound to a collection, or to `filter.collection`, by
	 * document name then page index; reads neither the HTML nor the
	 * elements of any page. */
	listPageCollectionBindings(filter?: {
		collection?: string;
	}): Promise<PageCollectionBinding[]>;
	/** Where the page `pageId` of the document `documentId` stands, or null;
	 * reads neither its HTML nor its elements. */
	locatePage(documentId: string, pageId: string): Promise<PageLocation | null>;
	/** How many documents are stored, item documents included unless told. */
	countDocuments(options?: { withoutItemDocuments?: boolean }): Promise<number>;
	/** The names of the stored documents, by last save then name. */
	listDocumentNames(options?: {
		withoutItemDocuments?: boolean;
	}): Promise<string[]>;
	/** The most recent pin timestamp, or null when nothing is pinned. */
	latestPinnedAt(): Promise<string | null>;
	/** The documents of the category `path` and of its subcategories, item
	 * documents included, by last save then name; no page is read. */
	listDocumentsInCategory(path: string): Promise<DocumentReference[]>;
	/** Write the category of each named document and advance its last save,
	 * in the given order, all or nothing; no page is written. */
	setDocumentCategories(moves: readonly DocumentCategoryMove[]): Promise<void>;
}
