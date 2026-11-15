import type { StructuredWorkspaceGroupValue } from "@maket/shared";

/** Text as search compares it: lower case, accents removed. */
export function searchText(value: unknown): string {
	return String(value)
		.normalize("NFD")
		.replace(/\p{M}+/gu, "")
		.toLowerCase();
}

/**
 * Text as the index orders it: case folded, digit runs compared by value.
 *
 * Without `locale`, case folding follows the locale of the process: the
 * SQLite adapter folds this way at every query. With `"und"`, folding does
 * not depend on the process: the PostgreSQL adapter folds this way for the
 * value it stores. The two orders differ only under a Turkish, Azerbaijani
 * or Lithuanian process locale.
 */
export function sortText(value: unknown, locale?: string): string {
	return String(value)
		.toLocaleLowerCase(locale)
		.replace(/\d+/g, (digits) =>
			digits.replace(/^0+(?=\d)/, "").padStart(20, "0"),
		);
}

export interface StoredItemQuery {
	workspaceId: string;
	collectionId: string;
	/** Rows whose value at one of `paths` contains `value`, ignoring case and
	 * accents. */
	text?: { value: string; paths: string[] };
	/** Rows whose value at `path` is one of `values`. */
	filters?: Array<{ path: string; values: StructuredWorkspaceGroupValue[] }>;
	sort?: { path: string; direction: "ascending" | "descending" };
	group?: { path: string; order: StructuredWorkspaceGroupValue[] };
	/** The key of the last row of the previous batch. */
	after?: StoredItemKey;
	limit: number;
}

/** Where a row sits in index order. */
export interface StoredItemKey {
	group?: { key: string; rank: number };
	/** Under a sort: the sort value, then the id. */
	sort?: { missing: number; type: number; value: string | number };
	/** Without a sort: the insertion sequence, then the id. */
	sequence?: number;
	id: string;
}

export interface StoredItemQueryRow {
	id: string;
	sequence: number;
	collectionId: string;
	bindingId: string;
	documentId: string;
	documentName: string;
	data: Record<string, unknown> | null;
	revision: number;
	key: StoredItemKey;
}

export interface StoredItemQueryResult {
	rows: StoredItemQueryRow[];
	total: number;
	/** Rows per group key over the whole query, in index order. */
	groups?: Array<{ key: string; count: number }>;
}
