/**
 * One query over `structured_workspace_items`, reading each row's query
 * index by JSON Pointer so that it answers what the SQLite adapter computes
 * at query time: the same rows, in the same index order, with the same keys.
 *
 * Index order: group rank, then, under a sort, missing values last, the type
 * rank, the numeric sort value, the text sort value (byte order) and the id;
 * else the insertion sequence and the id.
 */

import {
	type StoredItemKey,
	type StoredItemQuery,
	type StoredItemQueryResult,
	type StoredItemQueryRow,
	searchText,
} from "@maket/store";
import type { Session, TenantScope } from "./session.js";

/** The values of one query after the tenant `$1`, each named by its place. */
interface Parameters {
	values: unknown[];
	add(value: unknown, cast?: string): string;
}

function createParameters(): Parameters {
	const values: unknown[] = [];
	return {
		values,
		add(value, cast = "::text") {
			values.push(value);
			return `$${values.length + 1}${cast}`;
		},
	};
}

const entry = (pointer: string, field: string) =>
	`(query_index -> ${pointer} ->> '${field}')`;

export async function queryStoredItems(
	db: Session,
	scope: TenantScope,
	query: StoredItemQuery,
): Promise<StoredItemQueryResult> {
	const parameters = createParameters();
	const base = baseClause(scope, query, parameters);
	const groups = groupClause(query, parameters);
	const ctes = `WITH base AS (${base})${groups ? `, ${groups}` : ""}`;
	const countValues = [...parameters.values];
	const after = afterClause(query, parameters);
	const order = orderColumns(query)
		.map((column) => `${column.expr} ${column.direction}`)
		.join(", ");
	const limit = parameters.add(query.limit, "::bigint");
	const page = await db.rows<RawRow>(
		`${ctes} SELECT base.*${groups ? ", groups.grank AS grank" : ""} FROM base${groups ? " JOIN groups ON groups.gkey = base.gkey" : ""}${after ? ` WHERE ${after}` : ""} ORDER BY ${order} LIMIT ${limit}`,
		parameters.values,
	);
	const groupCounts = groups
		? await db.rows<{ gkey: string; gcount: string }>(
				`${ctes} SELECT gkey, gcount FROM groups ORDER BY grank`,
				countValues,
			)
		: undefined;
	const total = groupCounts
		? groupCounts.reduce((sum, group) => sum + Number(group.gcount), 0)
		: Number(
				(
					await db.row<{ total: string }>(
						`${ctes} SELECT count(*) AS total FROM base`,
						countValues,
					)
				)?.total ?? 0,
			);
	return {
		rows: page.map((row) => queryRow(row, query)),
		total,
		...(groupCounts
			? {
					groups: groupCounts.map((group) => ({
						key: group.gkey,
						count: Number(group.gcount),
					})),
				}
			: {}),
	};
}

// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
// The base query renders the SQL of every part of an item query.
function baseClause(
	scope: TenantScope,
	query: StoredItemQuery,
	parameters: Parameters,
): string {
	const where = [
		scope.is(),
		`workspace_id = ${parameters.add(query.workspaceId)}`,
		`collection_id = ${parameters.add(query.collectionId)}`,
	];
	if (query.text && query.text.paths.length > 0) {
		const pattern = parameters.add(
			`%${searchText(query.text.value).replace(/[\\%_]/g, (character) => `\\${character}`)}%`,
		);
		where.push(
			`(${query.text.paths
				.map(
					(path) =>
						`${entry(parameters.add(path), "s")} LIKE ${pattern} ESCAPE '\\'`,
				)
				.join(" OR ")})`,
		);
	} else if (query.text) where.push("FALSE");
	for (const filter of query.filters ?? []) {
		if (filter.values.length === 0) {
			where.push("FALSE");
			continue;
		}
		const values = filter.values.map((value) =>
			parameters.add(JSON.stringify(value)),
		);
		where.push(
			`coalesce(${entry(parameters.add(filter.path), "j")}, 'null') IN (${values.join(", ")})`,
		);
	}
	const columns = [
		"id",
		"sequence",
		"collection_id",
		"binding_id",
		"document_id",
		"document_name",
		"data::text AS data",
		"revision",
	];
	if (query.group)
		columns.push(
			`coalesce(${entry(parameters.add(query.group.path), "j")}, 'null') AS gkey`,
		);
	if (query.sort) {
		const sort = parameters.add(query.sort.path);
		const type = entry(sort, "t");
		columns.push(
			`CASE WHEN ${type} IS NULL THEN 1 ELSE 0 END AS missing`,
			`coalesce(${type}::int, 0) AS trank`,
			`CASE WHEN ${type} IS NULL THEN 0 ELSE ${entry(sort, "n")}::numeric END AS snum`,
			`${entry(sort, "o")} COLLATE "C" AS stext`,
		);
	}
	return `SELECT ${columns.join(", ")} FROM maket.structured_workspace_items WHERE ${where.join(" AND ")}`;
}

/** Rows and first sequence per group key, ranked: the ordered values first,
 * the others by first sequence. */
function groupClause(
	query: StoredItemQuery,
	parameters: Parameters,
): string | null {
	if (!query.group) return null;
	const ordered = query.group.order.map(
		(value, index) =>
			`WHEN ${parameters.add(JSON.stringify(value))} THEN ${index}`,
	);
	const rank = ordered.length
		? `CASE gkey ${ordered.join(" ")} ELSE NULL END`
		: "NULL::int";
	return `counted AS (SELECT gkey, count(*) AS gcount, min(sequence) AS first, ${rank} AS ordered FROM base GROUP BY gkey), groups AS (SELECT gkey, gcount, coalesce(ordered, ${ordered.length} + row_number() OVER (PARTITION BY ordered IS NULL ORDER BY first)) AS grank FROM counted)`;
}

interface OrderColumn {
	expr: string;
	direction: "ASC" | "DESC";
	cast: string;
	value: (key: StoredItemKey) => unknown;
}

const isText = (key: StoredItemKey) =>
	key.sort?.missing === 0 && (key.sort.type === 1 || key.sort.type === 3);

function orderColumns(query: StoredItemQuery): OrderColumn[] {
	const direction: OrderColumn["direction"] =
		query.sort?.direction === "descending" ? "DESC" : "ASC";
	return [
		...(query.group
			? [
					{
						expr: "grank",
						direction: "ASC" as const,
						cast: "::bigint",
						value: (key: StoredItemKey) => key.group?.rank ?? 0,
					},
				]
			: []),
		...(query.sort
			? [
					{
						expr: "missing",
						direction: "ASC" as const,
						cast: "::int",
						value: (key: StoredItemKey) => key.sort?.missing ?? 0,
					},
					{
						expr: "trank",
						direction,
						cast: "::int",
						value: (key: StoredItemKey) => key.sort?.type ?? 0,
					},
					{
						expr: "snum",
						direction,
						cast: "::numeric",
						value: (key: StoredItemKey) =>
							isText(key) ? null : String(key.sort?.value ?? 0),
					},
					{
						expr: "stext",
						direction,
						cast: '::text COLLATE "C"',
						value: (key: StoredItemKey) =>
							isText(key) ? String(key.sort?.value) : null,
					},
				]
			: [
					{
						expr: "sequence",
						direction: "ASC" as const,
						cast: "::bigint",
						value: (key: StoredItemKey) => key.sequence ?? 0,
					},
				]),
		{ expr: "id", direction: "ASC", cast: "::text", value: (key) => key.id },
	];
}

/** Rows after `query.after` in index order; the cursor's group takes its
 * current rank, or the rank it had when its group is gone. */
function afterClause(
	query: StoredItemQuery,
	parameters: Parameters,
): string | null {
	const after = query.after;
	if (!after) return null;
	const afterGroup = query.group
		? parameters.add(after.group?.key ?? "null")
		: "";
	const columns = orderColumns(query).map((column) => {
		const bound = parameters.add(column.value(after), column.cast);
		return {
			expr: column.expr === "grank" ? "groups.grank" : `base.${column.expr}`,
			bound:
				column.expr === "grank"
					? `coalesce((SELECT grank FROM groups WHERE gkey = ${afterGroup}), ${bound})`
					: bound,
			direction: column.direction,
		};
	});
	const alternatives = columns.map((column, index) =>
		[
			...columns
				.slice(0, index)
				.map(
					(previous) =>
						`${previous.expr} IS NOT DISTINCT FROM ${previous.bound}`,
				),
			`${column.expr} ${column.direction === "ASC" ? ">" : "<"} ${column.bound}`,
		].join(" AND "),
	);
	return `(${alternatives.map((alternative) => `(${alternative})`).join(" OR ")})`;
}

interface RawRow {
	id: string;
	sequence: string;
	collection_id: string;
	binding_id: string;
	document_id: string;
	document_name: string;
	data: string | null;
	revision: string;
	gkey?: string;
	grank?: string;
	missing?: number;
	trank?: number;
	snum?: string | null;
	stext?: string | null;
}

function queryRow(row: RawRow, query: StoredItemQuery): StoredItemQueryRow {
	return {
		id: row.id,
		sequence: Number(row.sequence),
		collectionId: row.collection_id,
		bindingId: row.binding_id,
		documentId: row.document_id,
		documentName: row.document_name,
		data: row.data === null ? null : JSON.parse(row.data),
		revision: Number(row.revision),
		key: {
			...(query.group
				? { group: { key: row.gkey ?? "null", rank: Number(row.grank ?? 0) } }
				: {}),
			...(query.sort
				? {
						sort: {
							missing: Number(row.missing ?? 0),
							type: Number(row.trank ?? 0),
							value:
								row.stext !== null && row.stext !== undefined
									? row.stext
									: Number(row.snum ?? 0),
						},
					}
				: { sequence: Number(row.sequence) }),
			id: row.id,
		},
	};
}
