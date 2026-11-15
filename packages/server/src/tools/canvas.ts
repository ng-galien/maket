/**
 * canvas pack — maket_canvas (single action: setup).
 *
 * The canvas is the document's physical frame: format, orientation, size in
 * mm, background. Pages live inside it. The other former members of this
 * pack have moved: get_state → maket_doc.state; open_preview + snapshot →
 * maket_preview.
 *
 * Deps: `documents` (lookup), `pageComposition` (persist + canvas:changed).
 */

import { asFunction } from "awilix";
import { z } from "zod";
import type { ToolHandler } from "../core/container.js";
import type { ToolPack } from "../core/tool-pack.js";
import type { Documents } from "../services/documents.js";
import type { PageComposition } from "../services/page-composition.js";
import { computeCanvasDims } from "../types.js";
import { lockGuard, text } from "./_helpers.js";

export interface CanvasDeps {
	documents: Documents;
	pageComposition: PageComposition;
}

const FormatSchema = z.enum([
	"A2",
	"A3",
	"A4",
	"A5",
	"A6",
	"A7",
	"A8",
	"DESKTOP",
	"TABLET",
	"MOBILE",
	"AUTO",
]);

const MarginsSchema = z.object({
	top: z.number(),
	right: z.number(),
	bottom: z.number(),
	left: z.number(),
});

const MaketCanvasSchema = z.object({
	doc: z.string().describe("Document name."),
	format: FormatSchema.optional().describe(
		"Paper (A2–A8, mm) or screen (DESKTOP/TABLET/MOBILE, mm-equivalent). Unspecified keeps the current value.",
	),
	width: z
		.number()
		.positive()
		.optional()
		.describe(
			"Width in millimetres for AUTO format; required on creation. Height follows each page content.",
		),
	orientation: z
		.enum(["portrait", "landscape"])
		.optional()
		.describe("Page orientation. Unspecified keeps the current value."),
	background: z
		.string()
		.optional()
		.describe(
			"CSS background colour. Unspecified keeps the current value. Prefer var(--charte-color-bg) when a charte is loaded.",
		),
	margins: MarginsSchema.optional().describe(
		"Per-side safe-zone insets in mm: {top, right, bottom, left}. The layout verdict reports `tight` when blocks cross into any band, and the client draws dashed guides at these insets. Unspecified keeps the current value.",
	),
});

const DESCRIPTION = [
	"When to use: set or update the canvas (physical frame) of a document — format, orientation, background, margins. Call this before adding content to a fresh doc, or when switching a doc between formats.",
	"",
	"Coordinates are in mm.",
	"  Paper sizes — A2=420×594, A3=297×420, A4=210×297, A5=148×210, A6=105×148, A7=74×105, A8=52×74.",
	"  Screen sizes — DESKTOP=288×205 (1440×1024), TABLET=167×239 (834×1194), MOBILE=79×170 (393×852).",
	"  AUTO — width in mm is required; each page height follows its content. Orientation is ignored. Use normal HTML flow rather than a fixed-height wrapper.",
	"Unspecified fields keep their current value.",
].join("\n");

type CanvasArgs = z.infer<typeof MaketCanvasSchema>;

// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
// Canvas setup intentionally coordinates document mutation, persistence, and the post-commit bus notification.
async function runCanvasSetup(
	args: CanvasArgs,
	documents: Documents,
	pageComposition: PageComposition,
): Promise<ReturnType<typeof text>> {
	const d = await documents.resolveOrLoad(args.doc);
	if (!d) return text(`Document "${args.doc}" not found`, true);
	const locked = lockGuard(d);
	if (locked) return locked;
	const fmt = args.format || d.canvas.format;
	const orient = args.orientation || d.canvas.orientation || "portrait";
	if (fmt === "AUTO" && args.width === undefined && d.canvas.format !== "AUTO")
		return text("AUTO format requires width in millimetres.", true);
	if (fmt !== "AUTO" && args.width !== undefined)
		return text("width is only supported with AUTO format.", true);
	const { w, h } = computeCanvasDims(fmt, orient, args.width ?? d.canvas.w);
	const updated = await pageComposition.setCanvas(d.name, {
		format: fmt,
		orientation: orient,
		w,
		h,
		bg: args.background || d.canvas.bg,
		margins: args.margins ?? d.canvas.margins,
	});
	if (!updated.ok) return text(updated.refusal.message, true);
	const m = d.canvas.margins;
	const mDesc = m
		? `  margins:{t:${m.top} r:${m.right} b:${m.bottom} l:${m.left}}mm`
		: "";
	return text(
		`Canvas: ${fmt} ${orient} (${w}x${fmt === "AUTO" ? "auto" : h}mm) bg=${d.canvas.bg}${mDesc}`,
	);
}

export function createMaketCanvasTool(deps: CanvasDeps): ToolHandler {
	const { documents, pageComposition } = deps;
	return {
		metadata: {
			name: "maket_canvas",
			description: DESCRIPTION,
			schema: MaketCanvasSchema,
		},
		handler: async (rawArgs) => {
			const args = MaketCanvasSchema.parse(rawArgs);
			return await runCanvasSetup(args, documents, pageComposition);
		},
	};
}

export const canvasPack: ToolPack = {
	id: "canvas",
	name: "Canvas",
	requires: ["documents", "pageComposition"],
	declaresTools: ["maket_canvas"],
	register(container) {
		container.register({
			maketCanvasTool: asFunction(createMaketCanvasTool).singleton(),
		});
	},
};
