import { searchText, sortText } from "@maket/store";

/** The locale the stored sort text is folded with, whatever the process. */
export const SORT_LOCALE = "und";

/**
 * What the SQLite adapter computes at query time for one node of item data:
 * `j` its minified JSON text, `t` its type rank (absent for null), `s` its
 * search text, and its sort value, `n` for numbers and booleans, `o` for
 * texts, objects and arrays.
 */
export interface IndexedValue {
	j: string;
	t?: 0 | 1 | 2 | 3;
	s?: string;
	n?: number;
	o?: string;
}

/**
 * The query index of item data: every node SQLite's path resolution reaches,
 * by JSON Pointer. A numeric segment reaches an array element only, as the
 * `$[n]` path SQLite resolves; an object key made of digits is not reachable.
 */
export function queryIndex(
	data: Record<string, unknown> | null,
): Record<string, IndexedValue> {
	const index: Record<string, IndexedValue> = {};
	if (data !== null) visitChildren(data, "", index);
	return index;
}

function visitChildren(
	value: unknown,
	pointer: string,
	index: Record<string, IndexedValue>,
): void {
	if (Array.isArray(value)) {
		value.forEach((element, position) => {
			visit(element, `${pointer}/${position}`, index);
		});
		return;
	}
	if (value === null || typeof value !== "object") return;
	for (const [key, element] of Object.entries(value)) {
		if (/^\d+$/.test(key)) continue;
		visit(
			element,
			`${pointer}/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`,
			index,
		);
	}
}

function visit(
	value: unknown,
	pointer: string,
	index: Record<string, IndexedValue>,
): void {
	if (value === undefined) return;
	index[pointer] = indexedValue(value);
	visitChildren(value, pointer, index);
}

export function indexedValue(value: unknown): IndexedValue {
	const j = JSON.stringify(value);
	if (value === null) return { j };
	if (typeof value === "number")
		return { j, t: 0, s: searchText(String(value)), n: value };
	if (typeof value === "string")
		return { j, t: 1, s: searchText(value), o: sortText(value, SORT_LOCALE) };
	if (typeof value === "boolean")
		return { j, t: 2, s: value ? "1" : "0", n: value ? 1 : 0 };
	return { j, t: 3, s: searchText(j), o: j };
}
