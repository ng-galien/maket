/**
 * pages pack — maket_page (compound).
 *
 * A single tool dispatches every page-structure verb. Page content lives in
 * HTML and is edited via maket_html; this tool only handles structure.
 *
 * Deps: `documents` (resolve + persist), `bus` (document:loaded — the client
 * re-fetches the doc tree after structural changes).
 */

import {
	hasJsonFormSlot,
	type JsonFormsTemplate,
	validateDocumentStatePageTemplate,
	validateJsonFormsTemplate,
} from "@maket/shared";
import type { Document, Page } from "@maket/store";
import { asFunction } from "awilix";
import { z } from "zod";
import type { ToolHandler } from "../core/container.js";
import type { ToolPack } from "../core/tool-pack.js";
import { templatedPageLinkError } from "../lib/page-links.js";
import { stripActiveHtml } from "../lib/strip-active-html.js";
import type { Bus } from "../services/bus.js";
import {
	type ChangeOutcome,
	type Documents,
	isRefusal,
	type Refusal,
	refuse,
} from "../services/documents.js";
import type { PageComposition } from "../services/page-composition.js";
import {
	lockedDocumentMessage,
	templateControlledPageMessage,
} from "../services/structured-workspace-policy.js";
import { json, lockGuard, templatePageGuard, text } from "./_helpers.js";
import { normalizeImageSrc } from "./html.js";

export interface PagesDeps {
	documents: Documents;
	bus: Bus;
	pageComposition: PageComposition;
}

const ActionSchema = z.enum([
	"add",
	"remove",
	"rename",
	"reorder",
	"list",
	"set_form",
	"get_form",
]);

const MaketPageSchema = z.object({
	action: ActionSchema.describe(
		"Operation to run. See the tool description for the action table.",
	),
	doc: z.string().describe("Document name (always required)."),
	page: z
		.union([z.string(), z.number()])
		.optional()
		.describe(
			"For remove/rename: target page — either 1-based index or page name.",
		),
	name: z
		.string()
		.optional()
		.describe("For add/rename: page name (new page name, or rename target)."),
	html: z
		.string()
		.optional()
		.describe(
			"For add: HTML body for the new page. Relative image src values are normalized to /assets/...",
		),
	json_forms: z
		.object({
			uischema: z.record(z.string(), z.unknown()).optional(),
		})
		.optional()
		.describe(
			"For add/set_form: JSON Forms template. Omit uischema to generate the form from the document-state JSON Schema.",
		),
	from: z.number().optional().describe("For reorder: source 1-based position."),
	to: z.number().optional().describe("For reorder: target 1-based position."),
});

const DESCRIPTION = [
	"When to use: manage page structure within a document — add, remove, rename, reorder, list. For page content, use maket_html instead.",
	"",
	"Manage pages within a document. HTML can embed the current JSON Forms template at <!--maket-json-form-->.",
	"  add      — append a page with html, json_forms, or both with one form slot; sets it active.",
	"  remove  — delete a page by 1-based index or name; refused if it's the last page.",
	"  rename  — rename a page by index or current name.",
	"  reorder — move a page from one 1-based position to another; activePage adjusts.",
	"  list     — list pages with their template format; the active page is marked ●.",
	"  set_form — replace the current form, preserving HTML with a form slot; without a slot, switch to a full-page form.",
	"  get_form — read one page's JSON Forms template.",
	"",
	"Note: charte compliance (token-literal colours, font-family, box-shadow) is enforced by maket_html set/patch, not by maket_page add. If the new page must match a charte, follow maket_page add with maket_html set to validate.",
].join("\n");

function pageElementCount(page: Page): number {
	return page.html ? (page.html.match(/data-id="[^"]+"/g) || []).length : 0;
}

function resolvePageIndex(d: Document, pageArg: unknown): number {
	if (typeof pageArg === "number") return Math.round(pageArg) - 1;
	if (typeof pageArg === "string") {
		const asNum = Number(pageArg);
		if (!Number.isNaN(asNum) && asNum >= 1) return Math.round(asNum) - 1;
		return d.pages.findIndex((p) => p.name === pageArg);
	}
	return -1;
}

// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
// MCP tool action handler for maket_page: routes actions over documents/bus.
async function handleMaketPageTool(
	rawArgs: unknown,
	deps: PagesDeps,
): Promise<ReturnType<typeof text>> {
	const { documents, bus } = deps;
	const args = MaketPageSchema.parse(rawArgs);
	const d = await documents.resolveOrLoad(args.doc);
	if (!d) return text(`Document "${args.doc}" not found`, true);
	if (args.action !== "list" && args.action !== "get_form") {
		const locked = lockGuard(d);
		if (locked) return locked;
	}
	switch (args.action) {
		case "add":
			return await runAdd(args, d, deps.pageComposition);
		case "remove":
			return await runRemove(args, d, deps.pageComposition);
		case "rename":
			return await runRename(args, d, documents, bus);
		case "reorder":
			return await runReorder(args, d, documents, bus);
		case "list":
			return runList(d);
		case "set_form":
			return await runSetForm(args, d, documents, bus);
		case "get_form":
			return runGetForm(args, d);
	}
}

export function createMaketPageTool(deps: PagesDeps): ToolHandler {
	return {
		metadata: {
			name: "maket_page",
			description: DESCRIPTION,
			schema: MaketPageSchema,
		},
		handler: async (rawArgs) => handleMaketPageTool(rawArgs, deps),
	};
}

type Args = z.infer<typeof MaketPageSchema>;

// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
// Page creation is MCP adapter orchestration across normalization, guarded
// persistence, and the post-commit bus notification.
async function runAdd(
	args: Args,
	d: Document,
	pageComposition: PageComposition,
) {
	if (!args.name) return text("name is required for action=add", true);
	if (args.html == null && args.json_forms == null) {
		return text("action=add requires html or json_forms", true);
	}
	if (args.json_forms) {
		try {
			validateJsonFormsTemplate(args.json_forms);
		} catch (error) {
			return text(error instanceof Error ? error.message : String(error), true);
		}
	}
	const html =
		args.html === undefined
			? undefined
			: stripActiveHtml(normalizeImageSrc(args.html));
	const pageLinkError = html ? templatedPageLinkError(html) : null;
	if (pageLinkError) return text(pageLinkError, true);
	const added = await pageComposition.appendPage(d.name, {
		name: args.name,
		html,
		jsonForms: args.json_forms as JsonFormsTemplate | undefined,
	});
	if (!added.ok) return text(added.refusal.message, true);
	const count = args.html ? (args.html.match(/data-id=/g) || []).length : 0;
	return text(
		`Added page "${args.name}" (${d.pages.length} pages total, page ${d.pages.length}) — ${count} elements`,
	);
}

// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
// MCP page mutation coordinates page lookup, guarded persistence, and the
// post-commit bus notification at the public adapter boundary.
async function runSetForm(
	args: Args,
	d: Document,
	documents: Documents,
	bus: Bus,
) {
	if (args.page == null)
		return text("page is required for action=set_form", true);
	if (!args.json_forms)
		return text("json_forms is required for action=set_form", true);
	const idx = resolvePageIndex(d, args.page);
	if (idx < 0 || idx >= d.pages.length)
		return text(`Page "${args.page}" not found`, true);
	const page = d.pages[idx];
	if (!page) return text(`Page "${args.page}" not found`, true);
	const controlled = templatePageGuard(d, page);
	if (controlled) return controlled;
	const template = args.json_forms as JsonFormsTemplate;
	const pageLabel = args.page;
	let outcome: ChangeOutcome<Page>;
	try {
		outcome = await documents.change(d, (document) => {
			const current = pageOf(document, page.id, pageLabel);
			if (isRefusal(current)) return current;
			try {
				validateJsonFormsTemplate(template);
				validateDocumentStatePageTemplate({
					...current,
					html: hasJsonFormSlot(current.html) ? current.html : undefined,
					jsonForms: template,
				});
			} catch (error) {
				return refuse(error instanceof Error ? error.message : String(error));
			}
			current.html = hasJsonFormSlot(current.html) ? current.html : undefined;
			current.jsonForms = template;
			document.activePage = document.pages.indexOf(current);
			return current;
		});
	} catch (error) {
		return text(error instanceof Error ? error.message : String(error), true);
	}
	if (!outcome.ok) return changeRefusal(outcome, args.doc);
	await bus.emit("document:loaded", { docName: outcome.document.name });
	return text(
		`Page "${outcome.value.name || outcome.document.pages.indexOf(outcome.value) + 1}" now uses JSON Forms.`,
	);
}

/** The page `pageId` of the current document, guards passed, or the
 * refusal its entry point answers. */
function pageOf(
	document: Document,
	pageId: string,
	pageLabel: number | string,
): Page | Refusal {
	const locked = lockedDocumentMessage(document);
	if (locked) return refuse(locked);
	const page = document.pages.find((candidate) => candidate.id === pageId);
	if (!page) return refuse(`Page "${pageLabel}" not found`);
	const controlled = templateControlledPageMessage(document, page);
	if (controlled) return refuse(controlled);
	return page;
}

/** The answer of a modification that did not write. */
function changeRefusal(
	outcome:
		| { ok: false; missing: true }
		| { ok: false; missing: false; message: string },
	docName: string,
) {
	return text(
		outcome.missing ? `Document "${docName}" not found` : outcome.message,
		true,
	);
}

function runGetForm(args: Args, d: Document) {
	if (args.page == null)
		return text("page is required for action=get_form", true);
	const idx = resolvePageIndex(d, args.page);
	const page = d.pages[idx];
	if (!page) return text(`Page "${args.page}" not found`, true);
	if (!page.jsonForms) return noFormYet(d, page, args.page);
	return json(page.jsonForms, { indent: 2 });
}

/** The answer of get_form on a page without a template: not an error, the
 * page simply has no form yet, and HTML and a form combine on one page. */
function noFormYet(d: Document, page: Page, pageRef: number | string) {
	const placement = hasJsonFormSlot(page.html)
		? "Its HTML has the <!--maket-json-form--> slot: set_form places the form there and keeps the HTML."
		: page.html
			? "HTML and a form combine on the same page: put the <!--maket-json-form--> slot in the HTML (maket_html), then set_form places the form there. Without the slot, set_form makes the page a full-page form."
			: "set_form makes it a full-page form; HTML with the <!--maket-json-form--> slot can be added around it.";
	return text(
		`Page "${page.name || pageRef}" has no JSON Forms template yet. ${placement}`,
		{
			next: [
				`maket_page action=set_form doc=${d.name} page=${pageRef} json_forms=<JSON Forms template>`,
			],
		},
	);
}

async function runRemove(
	args: Args,
	d: Document,
	pageComposition: PageComposition,
) {
	if (args.page == null)
		return text("page is required for action=remove", true);
	const page = d.pages[resolvePageIndex(d, args.page)];
	if (!page) return text(`Page "${args.page}" not found or out of range`, true);
	const result = await pageComposition.removePage(d.name, page.id);
	if (!result.ok) return text(result.refusal.message, true);
	return text(
		`Removed page "${page.name || "Untitled"}" (${d.pages.length} pages remaining)`,
	);
}

// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
// MCP page mutation coordinates validation, persistence, and its bus event.
async function runRename(
	args: Args,
	d: Document,
	documents: Documents,
	bus: Bus,
) {
	if (args.page == null)
		return text("page is required for action=rename", true);
	if (!args.name) return text("name is required for action=rename", true);
	const idx = resolvePageIndex(d, args.page);
	if (idx < 0 || idx >= d.pages.length)
		return text(`Page "${args.page}" not found or out of range`, true);
	const pg = d.pages[idx];
	if (!pg) return text(`Page "${args.page}" not found`, true);
	const controlled = templatePageGuard(d, pg);
	if (controlled) return controlled;
	const name = args.name;
	const pageLabel = args.page;
	const outcome = await documents.change(d, (document) => {
		const current = pageOf(document, pg.id, pageLabel);
		if (isRefusal(current)) return current;
		const oldName = current.name || "Untitled";
		current.name = name;
		return { oldName, index: document.pages.indexOf(current) };
	});
	if (!outcome.ok) return changeRefusal(outcome, args.doc);
	await bus.emit("document:loaded", { docName: outcome.document.name });
	return text(
		`Page ${outcome.value.index + 1} renamed: "${outcome.value.oldName}" → "${name}"`,
	);
}

// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
// MCP page mutation coordinates ordering, persistence, and its bus event.
async function runReorder(
	args: Args,
	d: Document,
	documents: Documents,
	bus: Bus,
) {
	if (args.from == null || args.to == null)
		return text("from and to are required for action=reorder", true);
	const from = Math.round(Number(args.from)) - 1;
	const to = Math.round(Number(args.to)) - 1;
	if (from < 0 || from >= d.pages.length)
		return text(`Source page ${args.from} out of range`, true);
	const movedId = d.pages[from]?.id;
	if (!movedId) return text("Page not found", true);
	const sourceLabel = args.from;
	const targetLabel = args.to;
	const outcome = await documents.change(d, (document) => {
		const locked = lockedDocumentMessage(document);
		if (locked) return refuse(locked);
		const source = document.pages.findIndex((page) => page.id === movedId);
		if (source < 0) return refuse(`Source page ${sourceLabel} out of range`);
		if (to < 0 || to >= document.pages.length)
			return refuse(`Target position ${targetLabel} out of range`);
		const movedPage = document.pages[source];
		if (!movedPage) return refuse("Page not found");
		const controlled = templateControlledPageMessage(document, movedPage);
		if (controlled) return refuse(controlled);
		const templatePageCount = document.pages.filter(
			(page, index) => index !== source && page.provenance?.kind === "template",
		).length;
		if (to < templatePageCount)
			return refuse(
				"Instance-owned pages must remain after the template-controlled pages.",
			);
		document.pages.splice(source, 1);
		document.pages.splice(to, 0, movedPage);
		if (document.activePage === source) {
			document.activePage = to;
		} else if (source < document.activePage && to >= document.activePage) {
			document.activePage--;
		} else if (source > document.activePage && to <= document.activePage) {
			document.activePage++;
		}
		return { movedPage, source };
	});
	if (!outcome.ok) return changeRefusal(outcome, args.doc);
	await bus.emit("document:loaded", { docName: outcome.document.name });
	return text(
		`Page "${outcome.value.movedPage.name || "Untitled"}" moved from position ${outcome.value.source + 1} to ${to + 1}`,
	);
}

function runList(d: Document) {
	const lines = d.pages.map((p, i) => {
		const active = i === d.activePage ? " ●" : "";
		const count = pageElementCount(p);
		const format = p.jsonForms
			? p.html
				? "HTML + JSON Forms"
				: "JSON Forms"
			: "HTML";
		return `  ${i + 1}. ${p.name || "Untitled"} (${format}, ${count} elements)${active}`;
	});
	return text(`${d.pages.length} pages:\n${lines.join("\n")}`);
}

export const pagesPack: ToolPack = {
	id: "pages",
	name: "Pages",
	requires: ["documents", "bus", "pageComposition"],
	declaresTools: ["maket_page"],
	register(container) {
		container.register({
			maketPageTool: asFunction(createMaketPageTool).singleton(),
		});
	},
};
