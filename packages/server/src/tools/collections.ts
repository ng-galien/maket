import {
	formatCollectionTemplateIssues,
	type CollectionSchema as MaketCollectionJsonSchema,
} from "@maket/shared";
import { asFunction } from "awilix";
import { z } from "zod";
import type { ToolHandler } from "../core/container.js";
import type { ToolPack } from "../core/tool-pack.js";
import type {
	CollectionCursors,
	CollectionCursorView,
} from "../services/collection-cursor.js";
import type {
	CollectionSchemaValidation,
	Collections,
} from "../services/collections.js";
import { text } from "./_helpers.js";

export interface CollectionsToolDeps {
	collections: Collections;
	collectionCursors: CollectionCursors;
}

const MaketCollectionSchema = z.object({
	action: z.enum([
		"list",
		"view",
		"create",
		"validate_schema",
		"change_schema",
		"add_row",
		"update_row",
		"delete_row",
		"delete",
		"bind",
		"unbind",
		"cursor",
	]),
	name: z.string().optional(),
	description: z.string().optional(),
	schema: z.record(z.string(), z.unknown()).optional(),
	data: z.record(z.string(), z.unknown()).optional(),
	row: z.string().optional(),
	doc: z.string().optional(),
	page: z.number().int().positive().optional(),
	mode: z.enum(["template", "rendered", "all"]).optional(),
});

const DESCRIPTION = [
	"When to use: manage data collections used by page placeholders.",
	"",
	"Collections are typed by JSON Schema and contain ordered members. A page can be bound to one collection; rendering then produces one page per member.",
	"  list   — list collections.",
	"  view   — read one collection with fields and members.",
	"  create — create an empty collection from a JSON Schema.",
	"  validate_schema — check a schema against existing members without saving.",
	"  change_schema — apply a schema only when existing members validate.",
	"  add_row / update_row / delete_row — edit collection members.",
	"  delete — remove a collection.",
	"  bind / unbind — bind or clear a collection on a document page.",
	"  cursor — read or move a bound page's preview cursor (doc + page required). Without mode/row it reads; with mode (template|rendered|all) and/or row (member id or 1-based number) it moves. The human's live canvas, this cursor and the exports all share this state.",
].join("\n");

export function createMaketCollectionTool({
	collections,
	collectionCursors,
}: CollectionsToolDeps): ToolHandler {
	return {
		metadata: {
			name: "maket_collection",
			description: DESCRIPTION,
			schema: MaketCollectionSchema,
		},
		handler: async (rawArgs) =>
			await handleCollectionTool(rawArgs, collections, collectionCursors),
	};
}

type Args = z.infer<typeof MaketCollectionSchema>;

async function handleCollectionTool(
	rawArgs: unknown,
	collections: Collections,
	collectionCursors: CollectionCursors,
) {
	const parsed = MaketCollectionSchema.safeParse(rawArgs);
	if (!parsed.success) return text(zodErrors(parsed.error), true);
	return await runCollectionAction(parsed.data, collections, collectionCursors);
}

async function runCollectionAction(
	args: Args,
	collections: Collections,
	collectionCursors: CollectionCursors,
) {
	try {
		return await dispatchCollectionAction(args, collections, collectionCursors);
	} catch (error) {
		return text(error instanceof Error ? error.message : String(error), true);
	}
}

async function dispatchCollectionAction(
	args: Args,
	collections: Collections,
	collectionCursors: CollectionCursors,
) {
	if (args.action === "list") return await runList(collections);
	if (args.action === "view") return await runView(args, collections);
	if (args.action === "create") return await runCreate(args, collections);
	if (args.action === "validate_schema")
		return await runValidateSchema(args, collections);
	if (args.action === "change_schema")
		return await runChangeSchema(args, collections);
	if (args.action === "add_row") return await runAddRow(args, collections);
	if (args.action === "update_row")
		return await runUpdateRow(args, collections);
	if (args.action === "delete_row")
		return await runDeleteRow(args, collections);
	if (args.action === "delete") return await runDelete(args, collections);
	if (args.action === "bind") return await runBind(args, collections);
	if (args.action === "cursor") return await runCursor(args, collectionCursors);
	return await runUnbind(args, collections);
}

async function runList(collections: Collections) {
	const list = await collections.list();
	if (list.length === 0) {
		return text(
			"No collections. Use maket_collection action=create to create one.",
		);
	}
	return text(
		`Collections (${list.length}):\n${list
			.map(
				(collection) =>
					`- ${collection.name}: ${collection.fieldCount} field(s), ${collection.memberCount} member(s)${collection.description ? ` — ${collection.description}` : ""}`,
			)
			.join("\n")}`,
	);
}

async function runView(args: Args, collections: Collections) {
	if (!args.name) return text("name is required for action=view", true);
	const collection = await collections.resolve(args.name);
	if (!collection) return text(`Collection not found: "${args.name}"`, true);
	const fields = await collections.fields(args.name);
	const lines = [
		`Collection: "${collection.name}"${collection.description ? ` — ${collection.description}` : ""}`,
		`Fields (${fields.length}):`,
		...fields.map(
			(field) =>
				`- ${field.key}: ${field.type}${field.required ? ", required" : ""}${field.title ? ` — ${field.title}` : ""}`,
		),
		`Members (${collection.members.length}):`,
		...collection.members
			.slice()
			.sort((a, b) => a.position - b.position)
			.map((member) => `- ${member.id}: ${JSON.stringify(member.data)}`),
	];
	return text(lines.join("\n"));
}

async function runCreate(args: Args, collections: Collections) {
	const name = requiredName(args, "create");
	const schema = requiredSchema(args, "create");
	const collection = await collections.create(name, schema, args.description);
	return text(`Collection "${collection.name}" created.`, {
		next: [
			`maket_collection action=add_row name=${collection.name} data='{"field_name":"value"}'`,
			`maket_collection action=bind doc=<doc> page=<page> name=${collection.name}`,
		],
	});
}

async function runValidateSchema(args: Args, collections: Collections) {
	const name = requiredName(args, "validate_schema");
	const result = await collections.validateSchema(
		name,
		requiredSchema(args, "validate_schema"),
	);
	return schemaValidationText(name, result, false);
}

async function runChangeSchema(args: Args, collections: Collections) {
	const name = requiredName(args, "change_schema");
	const result = await collections.changeSchema(
		name,
		requiredSchema(args, "change_schema"),
	);
	return schemaValidationText(name, result, true);
}

async function runAddRow(args: Args, collections: Collections) {
	const name = requiredName(args, "add_row");
	const data = requiredData(args, "add_row");
	const collection = await collections.addRow(name, data, args.row);
	const member = collection.members.at(-1);
	return text(
		`Row "${member?.id ?? ""}" added to collection "${collection.name}".`,
	);
}

async function runUpdateRow(args: Args, collections: Collections) {
	const name = requiredName(args, "update_row");
	const row = requiredRow(args, "update_row");
	const data = requiredData(args, "update_row");
	await collections.updateRow(name, row, data);
	return text(`Row "${row}" updated in collection "${name}".`);
}

async function runDeleteRow(args: Args, collections: Collections) {
	const name = requiredName(args, "delete_row");
	const row = requiredRow(args, "delete_row");
	await collections.deleteRow(name, row);
	return text(`Row "${row}" deleted from collection "${name}".`);
}

async function runDelete(args: Args, collections: Collections) {
	if (!args.name) return text("name is required for action=delete", true);
	const deleted = await collections.delete(args.name);
	if (!deleted) return text(`Collection not found: "${args.name}"`, true);
	return text(`Collection "${args.name}" deleted.`);
}

async function runBind(args: Args, collections: Collections) {
	if (!args.name) return text("name is required for action=bind", true);
	if (!args.doc) return text("doc is required for action=bind", true);
	if (!args.page) return text("page is required for action=bind", true);
	const doc = await collections.bindPage(args.doc, args.page - 1, args.name);
	const fields = await collections.fields(args.name);
	return text(
		`Collection "${args.name}" bound to "${doc.name}" page ${args.page}.`,
		{
			next: [
				`maket_html get doc=${doc.name} page=${args.page}`,
				`maket_html set doc=${doc.name} page=${args.page} html='<h1>{{ ${fields[0]?.key ?? "field_name"} }}</h1>'`,
				`maket_collection action=cursor doc=${doc.name} page=${args.page} mode=rendered row=1`,
			],
		},
	);
}

async function runCursor(args: Args, collectionCursors: CollectionCursors) {
	if (!args.doc) return text("doc is required for action=cursor", true);
	if (!args.page) return text("page is required for action=cursor", true);
	const pageIndex = args.page - 1;
	const reading = args.mode === undefined && args.row === undefined;
	if (!reading) {
		const memberId =
			args.row === undefined
				? undefined
				: await collectionCursors.memberIdForRow(args.doc, pageIndex, args.row);
		await collectionCursors.set(args.doc, pageIndex, {
			mode: args.mode,
			memberId,
		});
	}
	const view = await collectionCursors.describe(args.doc, pageIndex);
	if (!view) {
		return text(`Page ${args.page} of "${args.doc}" has no data source.`, {
			isError: !reading,
			next: [
				`maket_collection action=bind doc=${args.doc} page=${args.page} name=<collection>`,
			],
		});
	}
	return text(cursorSummaryText(view));
}

function cursorSummaryText(view: CollectionCursorView): string {
	const { cursor } = view;
	const label = view.rowLabel ? ` · "${view.rowLabel}"` : "";
	const rowInfo =
		view.rowNumber > 0
			? `row ${view.rowNumber}/${view.rowCount} (${cursor.memberId}${label})`
			: `no row (${view.rowCount} rows)`;
	return `Cursor on "${cursor.docName}" page ${cursor.pageIndex + 1}: collection "${cursor.collection}", mode ${cursor.mode}, ${rowInfo}. The live canvas and exports follow this cursor.`;
}

async function runUnbind(args: Args, collections: Collections) {
	if (!args.doc) return text("doc is required for action=unbind", true);
	if (!args.page) return text("page is required for action=unbind", true);
	const doc = await collections.clearPageBinding(args.doc, args.page - 1);
	return text(`Collection binding cleared on "${doc.name}" page ${args.page}.`);
}

function schemaValidationText(
	name: string,
	result: CollectionSchemaValidation,
	applied: boolean,
) {
	if (!result.valid) {
		return text(
			`Schema rejected for collection "${name}":\n${formatCollectionTemplateIssues(result.issues)}`,
			true,
		);
	}
	return text(
		applied
			? `Schema applied to collection "${name}".`
			: `Schema validates existing rows for collection "${name}".`,
	);
}

function requiredName(args: Args, action: string): string {
	if (!args.name) throw new Error(`name is required for action=${action}`);
	return args.name;
}

function requiredRow(args: Args, action: string): string {
	if (!args.row) throw new Error(`row is required for action=${action}`);
	return args.row;
}

function requiredSchema(args: Args, action: string): MaketCollectionJsonSchema {
	if (!args.schema) throw new Error(`schema is required for action=${action}`);
	return args.schema;
}

function requiredData(args: Args, action: string): Record<string, unknown> {
	if (!args.data) throw new Error(`data is required for action=${action}`);
	return args.data;
}

function zodErrors(error: z.ZodError): string {
	return error.issues
		.map((issue) => `${issue.path.join(".") || "args"}: ${issue.message}`)
		.join("\n");
}

export const collectionsPack: ToolPack = {
	id: "collections",
	name: "Collections",
	requires: ["collections", "collectionCursors"],
	declaresTools: ["maket_collection"],
	register(container) {
		container.register({
			maketCollectionTool: asFunction(createMaketCollectionTool).singleton(),
		});
	},
};
