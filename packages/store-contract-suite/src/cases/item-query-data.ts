import type { Store, StoredItemQuery } from "@maket/store";
import { addItem, workspace } from "../fixtures.js";

/** Item data mixing numbers, texts, booleans, nulls, absent values, objects
 * and arrays, in insertion order. */
export const queryRows: Array<[string, Record<string, unknown>]> = [
	[
		"i01",
		{ title: "Banane", price: 12, tag: "fruit", stock: true, size: { w: 1 } },
	],
	["i02", { title: "abricot", price: 2.5, tag: "fruit", stock: false }],
	["i03", { title: "Été 10", price: "12", tag: "1", stock: null }],
	["i04", { title: "été 9", price: -3, tag: 1 }],
	["i05", { title: "Zèbre", price: true, tag: null, size: [1, 2] }],
	["i06", { price: 100, tag: "légume" }],
	["i07", { title: "item 2", price: { a: 1 }, tag: "fruit" }],
	["i08", { title: "ÉTÉ", price: null }],
	["i09", { title: "Banane", price: 12, tag: "fruit", stock: false }],
	["i10", { title: "100%_sûr", price: 1e21, tag: "légume", stock: true }],
];

export async function seedQueryRows(store: Store): Promise<void> {
	await store.createStructuredWorkspace(workspace("ws"));
	for (const [id, data] of queryRows) await addItem(store, "ws", id, data);
}

export function query(
	extra: Omit<Partial<StoredItemQuery>, "workspaceId" | "collectionId">,
): StoredItemQuery {
	return { workspaceId: "ws", collectionId: "items", limit: 100, ...extra };
}

/** Every row of `base`, batch after batch of `limit`, following the keys. */
export async function walk(
	store: Store,
	base: StoredItemQuery,
	limit: number,
): Promise<string[]> {
	const seen: string[] = [];
	let after: StoredItemQuery["after"];
	for (;;) {
		const batch = await store.loadStructuredWorkspaceItemBatch({
			...base,
			limit,
			...(after ? { after } : {}),
		});
		seen.push(...batch.rows.map((row) => row.id));
		const last = batch.rows.at(-1);
		if (batch.rows.length < limit || !last) return seen;
		after = last.key;
	}
}

export async function ids(
	store: Store,
	base: StoredItemQuery,
): Promise<string[]> {
	return (await store.loadStructuredWorkspaceItemBatch(base)).rows.map(
		(row) => row.id,
	);
}
