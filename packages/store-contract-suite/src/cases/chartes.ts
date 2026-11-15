import { expect } from "vitest";
import type { ContractCase } from "../subject.js";

export const charteCases: ContractCase[] = [
	{
		name: "saves and loads chartes",
		covers: ["saveCharte", "loadAllChartes", "loadCharte"],
		async run({ store }) {
			await store.saveCharte({
				name: "brand",
				description: "Primary",
				tokens: { color: { primary: "#ff0" } },
			});
			const all = await store.loadAllChartes();
			expect(all).toHaveLength(1);
			expect(all[0]?.name).toBe("brand");
			const one = await store.loadCharte("brand");
			expect(one).toEqual({
				name: "brand",
				description: "Primary",
				tokens: { color: { primary: "#ff0" } },
			});
			expect(await store.loadCharte("absent")).toBeNull();
		},
	},
	{
		name: "replaces a charte and lists chartes by name in byte order",
		covers: ["saveCharte", "loadAllChartes"],
		async run({ store }) {
			for (const name of ["été", "Zinc", "alpha", "Beta"])
				await store.saveCharte({ name, tokens: {} });
			await store.saveCharte({
				name: "alpha",
				tokens: { font: { body: "Inter" } },
			});
			const all = await store.loadAllChartes();
			expect(all.map((charte) => charte.name)).toEqual([
				"Beta",
				"Zinc",
				"alpha",
				"été",
			]);
			expect(all[2]?.tokens).toEqual({ font: { body: "Inter" } });
		},
	},
	{
		name: "deleteCharte returns true when a charte existed",
		covers: ["deleteCharte"],
		async run({ store }) {
			await store.saveCharte({ name: "x", tokens: {} });
			expect(await store.deleteCharte("x")).toBe(true);
			expect(await store.deleteCharte("x")).toBe(false);
		},
	},
];
