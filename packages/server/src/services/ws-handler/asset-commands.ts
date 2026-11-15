/**
 * Asset workspace command handlers.
 */

import { normalizeCategoryPath, type WorkspaceCommand } from "@maket/shared";
import type { WsHandlerContext } from "./context.js";

export async function handleDeleteAsset(
	ctx: WsHandlerContext,
	msg: Extract<WorkspaceCommand, { type: "delete_asset" }>,
): Promise<void> {
	if (!msg.filename) return;
	const filename = String(msg.filename);
	if (!ctx.assets.exists(filename)) return;
	ctx.assets.remove(filename);
	await ctx.store.deleteAsset(filename);
	await ctx.bus.emit("assets:changed", {});
}

export async function handleUpdateAssetCategory(
	ctx: WsHandlerContext,
	msg: Extract<WorkspaceCommand, { type: "update_asset_category" }>,
): Promise<void> {
	if (!ctx.assets.exists(msg.filename)) return;
	const category = normalizeCategoryPath(msg.category);
	const current = await ctx.store.loadAsset(msg.filename);
	if (normalizeCategoryPath(current?.category) === category) return;
	await ctx.store.saveAsset({ filename: msg.filename, category });
	await ctx.bus.emit("assets:changed", {
		categoryUpdates: [{ filename: msg.filename, category }],
	});
}

export async function handleMoveAssetCategory(
	ctx: WsHandlerContext,
	msg: Extract<WorkspaceCommand, { type: "move_asset_category" }>,
): Promise<void> {
	const source = normalizeCategoryPath(msg.source);
	const destination = normalizeCategoryPath(msg.destination);
	if (!source || source === destination) return;
	if (destination.startsWith(`${source}/`)) {
		await ctx.bus.emit("toast", {
			key: "toast_asset_category_cycle",
			level: "error",
		});
		return;
	}

	const affected = (await ctx.store.loadAllAssets()).filter(
		(asset) =>
			asset.category === source || asset.category?.startsWith(`${source}/`),
	);
	if (affected.length === 0) return;
	const categoryUpdates = affected.map((asset) => {
		const category = asset.category ?? "";
		const suffix = category.slice(source.length);
		const nextCategory = `${destination}${suffix}`;
		return { filename: asset.filename, category: nextCategory };
	});
	await ctx.store.saveAssets(categoryUpdates);
	await ctx.bus.emit("assets:changed", { categoryUpdates });
}
