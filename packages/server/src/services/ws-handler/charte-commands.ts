/**
 * Charte workspace command handlers.
 */

import type { WorkspaceCommand } from "@maket/shared";
import type { Charte } from "@maket/store";
import { composeCharteCss } from "../../lib/charte-css.js";
import type { WsHandlerContext } from "./context.js";
import { isPlainObject, isStringArray } from "./context.js";

export async function handleCharteSave(
	ctx: WsHandlerContext,
	msg: Extract<WorkspaceCommand, { type: "charte_save" }>,
): Promise<void> {
	const name = String(msg.name || "").trim();
	if (!name) {
		await ctx.bus.emit("toast", {
			key: "toast_charte_name_required",
			level: "error",
		});
		return;
	}
	const invalid = validateCharteSavePayload(msg);
	if (invalid) {
		await ctx.bus.emit("toast", {
			key: "toast_charte_rejected",
			params: { name, reason: invalid },
			level: "error",
		});
		return;
	}
	const charte: Charte = {
		name,
		description: msg.description,
		tokens: (msg.tokens ?? {}) as Charte["tokens"],
	};
	if (msg.voice) charte.voice = msg.voice;
	if (msg.rules) charte.rules = msg.rules;
	await ctx.store.saveCharte(charte);
	await ctx.bus.emit("charte:updated", { name, css: composeCharteCss(charte) });
	await ctx.bus.emit("toast", {
		key: "toast_charte_saved",
		params: { name },
		level: "success",
	});
}

function validateCharteSavePayload(msg: {
	tokens?: unknown;
	voice?: unknown;
	rules?: unknown;
}): string | null {
	if (msg.tokens !== undefined) {
		if (!isPlainObject(msg.tokens)) return "tokens must be an object";
		for (const [group, bucket] of Object.entries(msg.tokens)) {
			if (!isPlainObject(bucket)) return `tokens.${group} must be an object`;
			for (const [k, v] of Object.entries(bucket)) {
				if (typeof v !== "string")
					return `tokens.${group}.${k} must be a string`;
			}
		}
	}
	if (msg.voice !== undefined) {
		if (!isPlainObject(msg.voice)) return "voice must be an object";
		const v = msg.voice;
		for (const key of ["personality", "do", "dont", "vocabulary"] as const) {
			if (v[key] !== undefined && !isStringArray(v[key]))
				return `voice.${key} must be a string[]`;
		}
		if (v.formality !== undefined && typeof v.formality !== "string")
			return "voice.formality must be a string";
	}
	if (msg.rules !== undefined) {
		if (!isPlainObject(msg.rules)) return "rules must be an object";
		for (const [k, val] of Object.entries(msg.rules)) {
			if (typeof val !== "string") return `rules.${k} must be a string`;
		}
	}
	return null;
}
