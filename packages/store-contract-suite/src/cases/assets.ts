import { expect } from "vitest";
import { secondsFormat } from "../fixtures.js";
import type { ContractCase } from "../subject.js";

export const assetCases: ContractCase[] = [
	{
		name: "saves and loads assets with tag serialization",
		covers: ["saveAsset", "loadAsset", "loadAllAssets"],
		async run({ store }) {
			await store.saveAsset({
				filename: "logo.png",
				title: "Logo",
				tags: ["brand", "primary"],
				width: 640,
				height: 480.5,
			});
			const asset = await store.loadAsset("logo.png");
			expect(asset).toEqual({
				filename: "logo.png",
				title: "Logo",
				description: null,
				category: null,
				tags: ["brand", "primary"],
				credit: null,
				width: 640,
				height: 480.5,
				orientation: null,
				created_at: expect.stringMatching(secondsFormat),
			});
			expect(await store.loadAllAssets()).toEqual([asset]);
			expect(await store.loadAsset("absent")).toBeNull();
		},
	},
	{
		name: "merges an asset update, keeping what it does not give",
		covers: ["saveAsset", "loadAsset"],
		async run({ store }) {
			await store.saveAsset({
				filename: "photo.jpg",
				title: "Photo",
				credit: "Studio",
				tags: ["a"],
			});
			await store.saveAsset({ filename: "photo.jpg", description: "Square" });
			expect(await store.loadAsset("photo.jpg")).toMatchObject({
				title: "Photo",
				description: "Square",
				credit: "Studio",
				tags: ["a"],
			});
			await store.saveAsset({ filename: "photo.jpg", tags: [] });
			expect((await store.loadAsset("photo.jpg"))?.tags).toEqual([]);
		},
	},
	{
		name: "rolls back every asset in a failed bulk save",
		covers: ["saveAssets"],
		async run({ store }) {
			const circularTags: unknown[] = [];
			circularTags.push(circularTags);
			await expect(
				store.saveAssets([
					{ filename: "first.png", category: "Campaigns" },
					{ filename: "invalid.png", tags: circularTags as string[] },
				]),
			).rejects.toThrow();
			expect(await store.loadAsset("first.png")).toBeNull();
			await store.saveAssets([{ filename: "a.png" }, { filename: "b.png" }]);
			expect(
				(await store.loadAllAssets()).map((asset) => asset.filename).sort(),
			).toEqual(["a.png", "b.png"]);
		},
	},
	{
		name: "deleteAsset returns true when an asset existed",
		covers: ["deleteAsset"],
		async run({ store }) {
			await store.saveAsset({ filename: "a.png" });
			expect(await store.deleteAsset("a.png")).toBe(true);
			expect(await store.deleteAsset("a.png")).toBe(false);
		},
	},
];
