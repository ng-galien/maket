import { expect } from "vitest";
import type { ContractCase } from "../subject.js";
import { ids, query, seedQueryRows, walk } from "./item-query-data.js";

const covers = ["loadStructuredWorkspaceItemBatch"];

export const itemQueryCases: ContractCase[] = [
	{
		name: "sorts texts case-folded, digit runs by value, absent values last",
		covers,
		async run({ store }) {
			await seedQueryRows(store);
			const ascending = query({
				sort: { path: "/title", direction: "ascending" },
			});
			expect(await ids(store, ascending)).toEqual([
				"i10",
				"i02",
				"i01",
				"i09",
				"i07",
				"i05",
				"i08",
				"i04",
				"i03",
				"i06",
			]);
			expect(
				(await store.loadStructuredWorkspaceItemBatch(ascending)).rows
					.slice(0, 3)
					.map((row) => row.key),
			).toEqual([
				{
					sort: { missing: 0, type: 1, value: "00000000000000000100%_sûr" },
					id: "i10",
				},
				{ sort: { missing: 0, type: 1, value: "abricot" }, id: "i02" },
				{ sort: { missing: 0, type: 1, value: "banane" }, id: "i01" },
			]);
			expect(
				await ids(
					store,
					query({ sort: { path: "/title", direction: "descending" } }),
				),
			).toEqual([
				"i03",
				"i04",
				"i08",
				"i05",
				"i07",
				"i01",
				"i09",
				"i02",
				"i10",
				"i06",
			]);
		},
	},
	{
		name: "sorts mixed values numbers, then texts, then booleans, then objects",
		covers,
		async run({ store }) {
			await seedQueryRows(store);
			const ascending = query({
				sort: { path: "/price", direction: "ascending" },
			});
			const result = await store.loadStructuredWorkspaceItemBatch(ascending);
			expect(result.total).toBe(10);
			expect(result.rows.map((row) => row.key)).toEqual([
				{ sort: { missing: 0, type: 0, value: -3 }, id: "i04" },
				{ sort: { missing: 0, type: 0, value: 2.5 }, id: "i02" },
				{ sort: { missing: 0, type: 0, value: 12 }, id: "i01" },
				{ sort: { missing: 0, type: 0, value: 12 }, id: "i09" },
				{ sort: { missing: 0, type: 0, value: 100 }, id: "i06" },
				{ sort: { missing: 0, type: 0, value: 1e21 }, id: "i10" },
				{
					sort: { missing: 0, type: 1, value: "00000000000000000012" },
					id: "i03",
				},
				{ sort: { missing: 0, type: 2, value: 1 }, id: "i05" },
				{ sort: { missing: 0, type: 3, value: '{"a":1}' }, id: "i07" },
				{ sort: { missing: 1, type: 0, value: 0 }, id: "i08" },
			]);
			expect(
				await ids(
					store,
					query({ sort: { path: "/price", direction: "descending" } }),
				),
			).toEqual([
				"i07",
				"i05",
				"i03",
				"i10",
				"i06",
				"i01",
				"i09",
				"i02",
				"i04",
				"i08",
			]);
			expect(
				await ids(
					store,
					query({ sort: { path: "/size/1", direction: "ascending" } }),
				),
			).toEqual([
				"i05",
				"i01",
				"i02",
				"i03",
				"i04",
				"i06",
				"i07",
				"i08",
				"i09",
				"i10",
			]);
		},
	},
	{
		name: "searches folded text, numbers and booleans, never null or absent values",
		covers,
		async run({ store }) {
			await seedQueryRows(store);
			const search = (value: string, paths: string[]) =>
				ids(store, query({ text: { value, paths } }));
			expect(await search("ETE", ["/title"])).toEqual(["i03", "i04", "i08"]);
			expect(await search("1", ["/tag", "/price", "/stock"])).toEqual([
				"i01",
				"i03",
				"i04",
				"i05",
				"i06",
				"i07",
				"i09",
				"i10",
			]);
			expect(await search("0%_s", ["/title"])).toEqual(["i10"]);
			expect(await search("nul", ["/tag", "/price", "/title"])).toEqual([]);
			expect(await search('"w"', ["/size"])).toEqual(["i01"]);
			expect(await search("a", [])).toEqual([]);
		},
	},
	{
		name: "filters on JSON values, a text and a number being different values",
		covers,
		async run({ store }) {
			await seedQueryRows(store);
			const filter = (
				filters: Array<{
					path: string;
					values: Array<string | number | boolean | null>;
				}>,
			) => ids(store, query({ filters }));
			expect(await filter([{ path: "/tag", values: ["fruit"] }])).toEqual([
				"i01",
				"i02",
				"i07",
				"i09",
			]);
			expect(await filter([{ path: "/tag", values: [1] }])).toEqual(["i04"]);
			expect(await filter([{ path: "/tag", values: [null] }])).toEqual([
				"i05",
				"i08",
			]);
			expect(
				await filter([
					{ path: "/stock", values: [false, true] },
					{ path: "/tag", values: ["fruit"] },
				]),
			).toEqual(["i01", "i02", "i09"]);
			expect(await filter([{ path: "/tag", values: [] }])).toEqual([]);
		},
	},
	{
		name: "groups by a JSON value, the ordered values first, then by first sequence",
		covers,
		async run({ store }) {
			await seedQueryRows(store);
			const result = await store.loadStructuredWorkspaceItemBatch(
				query({ group: { path: "/tag", order: ["fruit", "absent"] } }),
			);
			expect(result.rows.map((row) => row.id)).toEqual([
				"i01",
				"i02",
				"i07",
				"i09",
				"i03",
				"i04",
				"i05",
				"i08",
				"i06",
				"i10",
			]);
			expect(result.total).toBe(10);
			expect(result.groups).toEqual([
				{ key: '"fruit"', count: 4 },
				{ key: '"1"', count: 1 },
				{ key: "1", count: 1 },
				{ key: "null", count: 2 },
				{ key: '"légume"', count: 2 },
			]);
		},
	},
	{
		name: "walks every batch after the key of the last row, with groups and sorts",
		covers,
		async run({ store }) {
			await seedQueryRows(store);
			const grouped = query({
				group: { path: "/stock", order: [] },
				sort: { path: "/price", direction: "descending" },
			});
			const whole = await store.loadStructuredWorkspaceItemBatch(grouped);
			expect(whole.rows.map((row) => row.id)).toEqual([
				"i10",
				"i01",
				"i09",
				"i02",
				"i07",
				"i05",
				"i03",
				"i06",
				"i04",
				"i08",
			]);
			expect(whole.groups).toEqual([
				{ key: "true", count: 2 },
				{ key: "false", count: 2 },
				{ key: "null", count: 6 },
			]);
			expect(whole.rows[4]?.key).toEqual({
				group: { key: "null", rank: 3 },
				sort: { missing: 0, type: 3, value: '{"a":1}' },
				id: "i07",
			});
			for (const base of [
				grouped,
				query({ sort: { path: "/title", direction: "ascending" } }),
				query({ sort: { path: "/price", direction: "ascending" } }),
				query({}),
			]) {
				expect(await walk(store, base, 3)).toEqual(await ids(store, base));
			}
			const page = await store.loadStructuredWorkspaceItemBatch({
				...grouped,
				limit: 4,
			});
			expect(page.rows).toHaveLength(4);
			expect(page.total).toBe(10);
		},
	},
];
