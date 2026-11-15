import type { AssetInput, AssetRepository, AssetRow } from "@maket/store";
import type { Implementation } from "./implementation.js";
import {
	NOW_SECONDS,
	type Session,
	seconds,
	type TenantScope,
} from "./session.js";

const ASSET_COLUMNS = `filename, title, description, category, tags::text AS tags, credit,
  width, height, orientation, ${seconds("created_at")} AS created_at`;

type StoredAsset = Omit<AssetRow, "tags"> & { tags: string | null };

export function createAssetRepository(
	scope: TenantScope,
): Implementation<AssetRepository> {
	const upsert = `
    INSERT INTO maket.assets AS assets
      (tenant_id, filename, title, description, category, tags, credit, width, height, orientation, created_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, ${NOW_SECONDS})
    ON CONFLICT (tenant_id, filename) DO UPDATE SET
      title       = coalesce(excluded.title, assets.title),
      description = coalesce(excluded.description, assets.description),
      category    = coalesce(excluded.category, assets.category),
      tags        = CASE WHEN $11 THEN excluded.tags ELSE assets.tags END,
      credit      = coalesce(excluded.credit, assets.credit),
      width       = coalesce(excluded.width, assets.width),
      height      = coalesce(excluded.height, assets.height),
      orientation = coalesce(excluded.orientation, assets.orientation)`;
	const all = `SELECT ${ASSET_COLUMNS} FROM maket.assets
    WHERE ${scope.is()} ORDER BY created_at DESC, filename ASC`;
	const one = `SELECT ${ASSET_COLUMNS} FROM maket.assets WHERE ${scope.is()} AND filename = $2`;
	const remove = `DELETE FROM maket.assets WHERE ${scope.is()} AND filename = $2`;

	async function save(db: Session, asset: AssetInput): Promise<void> {
		const tags =
			typeof asset.tags === "string"
				? asset.tags
				: JSON.stringify(asset.tags ?? []);
		await db.run(upsert, [
			asset.filename,
			asset.title ?? null,
			asset.description ?? null,
			asset.category ?? null,
			tags,
			asset.credit ?? null,
			asset.width ?? null,
			asset.height ?? null,
			asset.orientation ?? null,
			asset.tags !== undefined,
		]);
	}

	return {
		async saveAsset(db, a) {
			await save(db, a);
		},
		async saveAssets(db, assets) {
			for (const asset of assets) await save(db, asset);
		},
		async loadAllAssets(db) {
			return (await db.rows<StoredAsset>(all)).map(assetFromStorage);
		},
		async loadAsset(db, filename) {
			const row = await db.row<StoredAsset>(one, [filename]);
			return row ? assetFromStorage(row) : null;
		},
		async deleteAsset(db, filename) {
			return (await db.run(remove, [filename])) > 0;
		},
	};
}

function assetFromStorage(row: StoredAsset): AssetRow {
	return { ...row, tags: JSON.parse(row.tags || "[]") };
}
