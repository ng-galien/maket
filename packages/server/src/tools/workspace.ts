/**
 * workspace pack — maket_workspace (compound).
 *
 * Session-level operations against the live workspace: focus a doc/page for
 * the preview, inspect a doc's current state, toggle its lock, and drain the
 * pending user-message queue (element flags, drops, review notes, workspace
 * alerts). Document lifecycle (new/delete/duplicate/rename/meta/export/import)
 * stays in maket_doc — this tool only touches what's in-session.
 *
 * Deps: `documents` (resolve + change for lock), `bus` (document:loaded,
 * meta:updated, toast), `pending` (queue read + ack).
 */

import type { Document, Page } from "@maket/store";
import { asFunction } from "awilix";
import { z } from "zod";
import type { ToolHandler } from "../core/container.js";
import type { ToolPack } from "../core/tool-pack.js";
import type { Annotations } from "../services/annotations.js";
import type { Bus } from "../services/bus.js";
import type {
	CollectionCursors,
	CollectionCursorView,
} from "../services/collection-cursor.js";
import type { DisplayedDocuments } from "../services/displayed-documents.js";
import type { Documents } from "../services/documents.js";
import { json, text } from "./_helpers.js";

export interface WorkspaceDeps {
	documents: Documents;
	bus: Bus;
	pending: Annotations;
	collectionCursors: CollectionCursors;
	displayedDocuments: DisplayedDocuments;
}

const ActionSchema = z.enum([
	"focus",
	"state",
	"lock",
	"fit_view",
	"list_messages",
	"ack_messages",
]);

const MaketWorkspaceSchema = z.object({
	action: ActionSchema.describe(
		"Operation to run. See the tool description for the action table.",
	),
	doc: z
		.string()
		.trim()
		.min(1)
		.optional()
		.describe(
			"The document in scope. Required for focus/state/lock. For list_messages, pass an exact document name to read only its annotations; omit to read all document and workspace messages.",
		),
	page: z
		.number()
		.int()
		.positive()
		.optional()
		.describe("For focus: 1-based page number to make active."),
	locked: z
		.boolean()
		.optional()
		.describe(
			"For lock: true to lock the document, false to unlock. Omit to toggle.",
		),
	ids: z
		.array(z.string().trim().min(1))
		.min(1)
		.optional()
		.describe("For ack_messages: message ids to mark processed."),
});

const DESCRIPTION = [
	"When to use: every session-level interaction with the live workspace — open a doc/page in the preview, inspect a doc's current state, toggle its lock, and process the user-message queue. For persistent CRUD on documents (create, rename, delete, duplicate, meta, import/export) use maket_doc.",
	"",
	"  focus         — open `doc` at page `page` in the live preview (sets active doc + active page).",
	"  state         — summarise `doc`'s current state: canvas, pages with element counts and data-source cursors (collection · mode · row), charte, pending messages.",
	"  lock          — lock or unlock `doc`. When locked, every doc-scoped mutation refuses until it's unlocked. Pass locked=true/false, or omit to toggle.",
	"  fit_view      — zoom out the client to fit the whole workspace (same as the Maximize button).",
	"  list_messages — return pending annotations as JSON. With `doc`, return only that document's messages; without it, return all document and workspace messages. Each message carries `docName` (or none for workspace scope), `pageIndex` and `elementId` for its anchor, `text`, `ts`; a note the person changed after sending also carries `edited: true` and `editedAt` (epoch ms) — act on the current `text`.",
	"  ack_messages  — drop the given `ids` from whichever bucket they live in.",
].join("\n");

function pageElementCount(page: Page): number {
	return page.html ? (page.html.match(/data-id="[^"]+"/g) || []).length : 0;
}

export function createMaketWorkspaceTool(deps: WorkspaceDeps): ToolHandler {
	const { documents, bus, pending, collectionCursors, displayedDocuments } =
		deps;
	return {
		metadata: {
			name: "maket_workspace",
			description: DESCRIPTION,
			schema: MaketWorkspaceSchema,
		},
		handler: async (rawArgs) => {
			const args = MaketWorkspaceSchema.parse(rawArgs);
			switch (args.action) {
				case "focus":
					return await runFocus(args, documents, bus);
				case "state":
					return await runState(args, {
						documents,
						pending,
						collectionCursors,
						displayedDocuments,
					});
				case "lock":
					return await runLock(args, documents, bus);
				case "fit_view":
					return await runFitView(bus);
				case "list_messages":
					return await runListMessages(args, pending);
				case "ack_messages":
					return await runAckMessages(args, pending);
			}
		},
	};
}

type Args = z.infer<typeof MaketWorkspaceSchema>;

// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
// MCP tool action `runFocus`: edge adapter over services/store/bus, not domain ownership.
async function runFocus(args: Args, documents: Documents, bus: Bus) {
	if (!args.doc) return text("doc is required for action=focus", true);
	if (args.page == null) return text("page is required for action=focus", true);
	const pageIdx = args.page - 1;
	const d = await documents.focus(args.doc, pageIdx);
	if (!d) return text(`Document "${args.doc}" not found`, true);
	if (d === "page-missing") {
		const current = await documents.resolveOrLoad(args.doc);
		return text(
			`Page ${args.page} not found (${current?.pages.length ?? 0} pages)`,
			true,
		);
	}
	const p = d.pages[pageIdx];
	if (!p) return text(`Page ${args.page} not found`, true);
	const dc = d.canvas;
	const charteName = d.meta?.charte;
	const charteInfo = charteName
		? `\nCharte: "${charteName}" — use maket_charte view to apply brand styles`
		: "\n⚠ No charte associated — use maket_doc meta to set one";
	await bus.emit("document:focused", { docName: d.name });
	return text(
		`Focused "${d.name}" page ${args.page}/${d.pages.length}: "${p.name || "Untitled"}" [${d.category || "general"}] (${dc.format} ${dc.orientation} ${dc.w}x${dc.h}mm, ${pageElementCount(p)} elements)${charteInfo}`,
	);
}

async function pageStateLines(
	d: Document,
	collectionCursors: CollectionCursors,
): Promise<string[]> {
	const pageLines: string[] = [];
	for (const [i, p] of d.pages.entries()) {
		const count = p.html?.match(/data-id="[^"]+"/g)?.length ?? 0;
		const view = p.collection?.name
			? await collectionCursors.describe(d.name, i)
			: null;
		const binding = view ? `  ⛁ ${cursorLine(view)}` : "";
		pageLines.push(
			`  ${i + 1}. ${p.name || `Page ${i + 1}`} (${count} el.)${binding}`,
		);
	}
	return pageLines;
}

async function runState(
	args: Args,
	{
		documents,
		pending,
		collectionCursors,
		displayedDocuments,
	}: Omit<WorkspaceDeps, "bus">,
) {
	if (!args.doc) return text("doc is required for action=state", true);
	const d = await documents.resolveOrLoad(args.doc);
	if (!d) return text(`Document "${args.doc}" not found`, true);
	const pendingCount = (await pending.forDoc(d.name)).length;
	const displayed = displayedDocuments.has(d.name);
	const pageLines = await pageStateLines(d, collectionCursors);
	const lines = [
		`Document: "${d.name}" [${d.category}]  ${d.canvas.format} ${d.canvas.orientation} ${d.canvas.w}×${d.canvas.h}mm`,
		displayed
			? ""
			: "⚠ Not displayed in front — use maket_workspace focus to open it",
		d.meta?.charte ? `Charte: ${d.meta.charte}` : "⚠ No charte",
		`Pages (${d.pages.length}):`,
		...pageLines,
		pendingCount > 0
			? `📌 ${pendingCount} pending message(s) — use maket_workspace list_messages`
			: "",
	].filter(Boolean);
	return text(lines.join("\n"));
}

function cursorLine(view: CollectionCursorView): string {
	const row =
		view.rowNumber > 0
			? `row ${view.rowNumber}/${view.rowCount}`
			: `${view.rowCount} rows`;
	return `${view.cursor.collection} · ${view.cursor.mode} · ${row}`;
}

async function runLock(args: Args, documents: Documents, bus: Bus) {
	if (!args.doc) return text("doc is required for action=lock", true);
	const outcome = await documents.change(args.doc, (document) => {
		if (!document.meta) document.meta = {};
		const locked = args.locked ?? !(document.meta.locked === true);
		document.meta.locked = locked;
		return locked;
	});
	if (!outcome.ok) return text(`Document "${args.doc}" not found`, true);
	const { value: next, document: d } = outcome;
	await bus.emit("meta:updated", { docName: d.name });
	await bus.emit("toast", {
		key: next ? "toast_document_locked" : "toast_document_unlocked",
		params: { doc: d.name },
		level: "info",
	});
	return text(
		next
			? `🔒 Locked "${d.name}" — MCP tools will refuse to edit it until unlocked.`
			: `🔓 Unlocked "${d.name}".`,
	);
}

async function runFitView(bus: Bus) {
	await bus.emit("workspace:fit-view", {});
	return text("Workspace fit-to-view triggered.");
}

async function runListMessages(args: Args, pending: Annotations) {
	const list = args.doc ? await pending.forDoc(args.doc) : await pending.all();
	return json(list, {
		key: "messages",
		indent: 2,
		...(list.length === 0 ? { text: "No pending messages" } : {}),
	});
}

async function runAckMessages(args: Args, pending: Annotations) {
	if (!args.ids?.length)
		return text("ids is required for action=ack_messages", true);
	const { matched, unknown } = await pending.ack(args.ids);
	if (matched.length === 0) {
		return text(
			`No matches: ${args.ids.length} id(s) did not correspond to any pending message. Use maket_workspace list_messages to see current ids.`,
			true,
		);
	}
	const suffix =
		unknown.length > 0
			? ` (${unknown.length} unknown id(s) ignored: ${unknown.join(", ")})`
			: "";
	return text(
		`Acknowledged ${matched.length} of ${args.ids.length} message(s)${suffix}.`,
	);
}

export const workspacePack: ToolPack = {
	id: "workspace",
	name: "Workspace",
	requires: [
		"documents",
		"bus",
		"pending",
		"collectionCursors",
		"displayedDocuments",
	],
	declaresTools: ["maket_workspace"],
	register(container) {
		container.register({
			maketWorkspaceTool: asFunction(createMaketWorkspaceTool).singleton(),
		});
	},
};
