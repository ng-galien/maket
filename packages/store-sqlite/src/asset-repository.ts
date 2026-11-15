import type { DatabaseSync, StatementSync } from "node:sqlite";
import type { AssetInput, AssetRepository, AssetRow } from "@maket/store";
import type { Synchronous } from "./synchronous.js";

const ASSET_UPSERT_SQL = `
  INSERT INTO assets (filename, title, description, category, tags, credit, width, height, orientation, created_at)
  VALUES ($filename, $title, $description, $category, $tags, $credit, $width, $height, $orientation, datetime('now'))
  ON CONFLICT(filename) DO UPDATE SET
    title = coalesce(excluded.title, assets.title),
    description = coalesce(excluded.description, assets.description),
    category = coalesce(excluded.category, assets.category),
    tags = CASE WHEN $tags_set = 1 THEN excluded.tags ELSE assets.tags END,
    credit = coalesce(excluded.credit, assets.credit),
    width = coalesce(excluded.width, assets.width),
    height = coalesce(excluded.height, assets.height),
    orientation = coalesce(excluded.orientation, assets.orientation)
`;

export function createAssetRepository(
	db: DatabaseSync,
): Synchronous<AssetRepository> {
	const statements = prepareAssetStatements(db);
	const saveAsset = (asset: AssetInput) => {
		const tagsSet = asset.tags !== undefined ? 1 : 0;
		const tagsValue =
			typeof asset.tags === "string"
				? asset.tags
				: JSON.stringify(asset.tags ?? []);
		statements.assetUpsert.run({
			filename: asset.filename,
			title: asset.title ?? null,
			description: asset.description ?? null,
			category: asset.category ?? null,
			tags: tagsValue,
			tags_set: tagsSet,
			credit: asset.credit ?? null,
			width: asset.width ?? null,
			height: asset.height ?? null,
			orientation: asset.orientation ?? null,
		});
	};

	return {
		saveAsset(a) {
			saveAsset(a);
		},
		saveAssets(assets) {
			db.exec("SAVEPOINT maket_repository");
			try {
				for (const asset of assets) saveAsset(asset);
				db.exec("RELEASE maket_repository");
			} catch (error) {
				db.exec("ROLLBACK TO maket_repository; RELEASE maket_repository");
				throw error;
			}
		},
		loadAllAssets() {
			return (statements.assetSelectAll.all() as any[]).map(assetFromStorage);
		},
		loadAsset(filename) {
			const row = statements.assetSelectOne.get({ filename }) as any;
			if (!row) return null;
			return assetFromStorage(row);
		},
		deleteAsset(filename) {
			const result = statements.assetDelete.run({ filename });
			return result.changes > 0;
		},
	};
}

function prepareAssetStatements(db: DatabaseSync): {
	assetUpsert: StatementSync;
	assetSelectAll: StatementSync;
	assetSelectOne: StatementSync;
	assetDelete: StatementSync;
} {
	return {
		assetUpsert: db.prepare(ASSET_UPSERT_SQL),
		assetSelectAll: db.prepare("SELECT * FROM assets ORDER BY created_at DESC"),
		assetSelectOne: db.prepare(
			"SELECT * FROM assets WHERE filename = $filename",
		),
		assetDelete: db.prepare("DELETE FROM assets WHERE filename = $filename"),
	};
}

function assetFromStorage(row: any): AssetRow {
	return { ...row, tags: JSON.parse(row.tags || "[]") };
}
