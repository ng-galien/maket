import type {
	StructuredWorkspaceDataSchema,
	StructuredWorkspaceDataSource,
	StructuredWorkspaceDefinition,
	StructuredWorkspaceItemReference,
	StructuredWorkspaceRepresentationSchema,
} from "@maket/shared";
import type {
	StoredItemQuery,
	StoredItemQueryResult,
} from "./structured-workspace-item-query.js";

export interface NewStructuredWorkspace {
	id: string;
	name: string;
	description?: string;
	dataSource?: StructuredWorkspaceDataSource;
	dataSchema: StructuredWorkspaceDataSchema;
	representationSchema: StructuredWorkspaceRepresentationSchema;
}

/** One stored item: its row, its whole data and the revision a write must
 * expect. Data is null for a row migrated without a document state. */
export interface StoredStructuredWorkspaceItem
	extends StructuredWorkspaceItemReference {
	data: Record<string, unknown> | null;
	revision: number;
}

export type NewStructuredWorkspaceItem = Omit<
	StoredStructuredWorkspaceItem,
	"sequence" | "revision" | "data"
> & { data: Record<string, unknown>; revision?: number };

/** An item whose document exists, with what that document says of itself. */
export interface OpenedStructuredWorkspaceItem
	extends StructuredWorkspaceItemReference {
	pinnedAt: string | null;
	locked: boolean;
	/** The workspace and item the document's own meta names. */
	owner: { workspaceId: string | null; itemId: string | null };
}

/** An item whose reserved document name another document bears. */
export interface StructuredWorkspaceItemNameConflict {
	item: StructuredWorkspaceItemReference;
	holder: string;
}

/** A write at an expected revision: the written item, or the current one
 * (null when the item is gone) when the revision did not match. */
export type StructuredWorkspaceItemWrite =
	| { written: true; item: StoredStructuredWorkspaceItem }
	| { written: false; current: StoredStructuredWorkspaceItem | null };

export interface StructuredWorkspaceRepository {
	createStructuredWorkspace(
		workspace: NewStructuredWorkspace,
	): Promise<StructuredWorkspaceDefinition>;
	/** The definition with its item count per collection; no item row. */
	loadStructuredWorkspace(
		name: string,
	): Promise<StructuredWorkspaceDefinition | null>;
	loadAllStructuredWorkspaces(): Promise<StructuredWorkspaceDefinition[]>;
	/** The items of a workspace whose document exists. */
	loadOpenedStructuredWorkspaceItems(
		workspaceId: string,
	): Promise<OpenedStructuredWorkspaceItem[]>;
	/** The items of a workspace whose document name another document bears. */
	loadStructuredWorkspaceItemNameConflicts(
		workspaceId: string,
	): Promise<StructuredWorkspaceItemNameConflict[]>;
	/** The name of a locked document the workspace owns, or null. */
	loadLockedStructuredWorkspaceDocument(
		workspaceId: string,
	): Promise<string | null>;
	/** One item row of a workspace with its data, or null when the workspace
	 * has no such item. */
	loadStructuredWorkspaceItem(
		workspaceId: string,
		itemId: string,
	): Promise<StoredStructuredWorkspaceItem | null>;
	/** One batch of the items of a collection matching `query`, in index
	 * order after `query.after`, with the total and the group counts. */
	loadStructuredWorkspaceItemBatch(
		query: StoredItemQuery,
	): Promise<StoredItemQueryResult>;
	/** The item whose document bears `documentName`, in any workspace. */
	loadStructuredWorkspaceItemByDocumentName(documentName: string): Promise<{
		workspaceId: string;
		item: StoredStructuredWorkspaceItem;
	} | null>;
	renameStructuredWorkspace(
		workspaceId: string,
		newName: string,
		expectedRevision: number,
		documentRenames: Array<{ id: string; newName: string }>,
	): Promise<{
		workspace: StructuredWorkspaceDefinition;
		renamedDocuments: Array<{ id: string; oldName: string; newName: string }>;
	}>;
	deleteStructuredWorkspaceCascade(
		workspaceId: string,
	): Promise<Array<{ id: string; name: string }>>;
	updateStructuredWorkspace(
		name: string,
		expectedRevision: number,
		dataSchema: StructuredWorkspaceDataSchema,
		representationSchema: StructuredWorkspaceRepresentationSchema,
		dataSource?: StructuredWorkspaceDataSource,
	): Promise<StructuredWorkspaceDefinition>;
	/** Insert an item last in its collection under the next value of the
	 * collection's sequence counter, at revision 1 unless given. A sequence is
	 * never given twice, even after deletes, so a cursor keyed on it stays
	 * valid. */
	addStructuredWorkspaceItem(
		workspaceId: string,
		item: NewStructuredWorkspaceItem,
	): Promise<StoredStructuredWorkspaceItem>;
	/** Replace an item's data when its revision is `expectedRevision`. */
	putStructuredWorkspaceItem(
		workspaceId: string,
		itemId: string,
		expectedRevision: number,
		data: Record<string, unknown>,
	): Promise<StructuredWorkspaceItemWrite>;
	/** Delete an item, only at `expectedRevision` when given, leaving the
	 * other sequences as they are; false when no row matched. */
	deleteStructuredWorkspaceItem(
		workspaceId: string,
		itemId: string,
		expectedRevision?: number,
	): Promise<boolean>;
}
