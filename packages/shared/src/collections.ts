import Ajv from "ajv";
import type { TemplateSpans } from "mustache";
import Mustache from "mustache";

export interface Collection {
	name: string;
	description?: string;
	schema: CollectionSchema;
	members: CollectionMember[];
}

export interface CollectionReference {
	name: string;
}

export type CollectionSchema = Record<string, unknown> & {
	type?: unknown;
	properties?: Record<string, unknown>;
	required?: unknown;
	additionalProperties?: unknown;
};

export interface CollectionMember {
	id: string;
	position: number;
	data: Record<string, unknown>;
}

export interface CollectionMemberReference {
	collection: CollectionReference;
	id: string;
}

export interface CollectionField {
	key: string;
	title?: string;
	type: string;
	required: boolean;
}

export interface CollectionSummary {
	name: string;
	description?: string;
	fieldCount: number;
	memberCount: number;
}

export type GeneratedPlaceholder =
	| "page.number"
	| "page.total"
	| "member.number"
	| "member.total";

export type CollectionPlaceholder =
	| { kind: "collectionField"; field: string }
	| { kind: "generatedValue"; value: GeneratedPlaceholder };

export interface CollectionPlaceholderOccurrence {
	raw: string;
	name: string;
	start: number;
	end: number;
	placeholder?: CollectionPlaceholder;
}

export type CollectionTemplateIssueCode =
	| "duplicateField"
	| "invalidField"
	| "invalidMember"
	| "invalidSchema"
	| "invalidTemplate"
	| "malformedPlaceholder"
	| "placeholderInAttribute"
	| "unsupportedCollectionField"
	| "unsupportedTemplateFeature"
	| "unknownCollectionField"
	| "unknownGeneratedValue";

export interface CollectionTemplateIssue {
	code: CollectionTemplateIssueCode;
	message: string;
	placeholder?: string;
	field?: string;
	memberId?: string;
	start?: number;
	end?: number;
}

export interface CollectionRenderContext {
	member: CollectionMember;
	memberNumber: number;
	memberTotal: number;
	pageNumber: number;
	pageTotal: number;
}

export const generatedPlaceholders = [
	"page.number",
	"page.total",
	"member.number",
	"member.total",
] as const satisfies readonly GeneratedPlaceholder[];

const fieldKeyPattern = /^[a-z][a-z0-9_]*$/;
const generatedPlaceholderSet = new Set<string>(generatedPlaceholders);
const collectionValueToken = "name";
const collectionPlaceholderAttribute = "data-collection-placeholder";
const collectionPlaceholderKindAttribute = "data-collection-placeholder-kind";
const collectionPlaceholderBoundAttribute = "data-collection-bound";
const scalarJsonTypes = new Set(["string", "number", "integer", "boolean"]);
type TemplateToken = TemplateSpans[number];

export function parseCollectionPlaceholder(
	source: string,
): CollectionPlaceholder | null {
	const occurrences = listCollectionPlaceholders(source.trim());
	if (occurrences.length !== 1) return null;
	const [occurrence] = occurrences;
	if (!occurrence) return null;
	return occurrence.raw === source.trim()
		? (occurrence.placeholder ?? null)
		: null;
}

export function parseCollectionPlaceholderName(
	name: string,
): CollectionPlaceholder | null {
	if (isGeneratedPlaceholder(name)) {
		return { kind: "generatedValue", value: name };
	}
	if (fieldKeyPattern.test(name)) {
		return { kind: "collectionField", field: name };
	}
	return null;
}

export function listCollectionPlaceholders(
	template: string,
): CollectionPlaceholderOccurrence[] {
	const parsed = parseTemplate(template);
	if (!parsed.tokens) return [];
	return parsed.tokens.flatMap((token) =>
		collectionPlaceholderOccurrences(template, token),
	);
}

/** The schemas a collection cites by `$ref`, directly or through others,
 * by their `$id`: the ones its library holds. */
export type CitedSchemas = ReadonlyMap<string, CollectionSchema>;

/** The collection checks bound to one Ajv instance. A collection is checked
 * with the schemas it cites, read from its own library: a citation resolves
 * against them only. */
export interface CollectionValidator {
	validateCollectionTemplate(
		template: string,
		collection: Collection,
		cited: CitedSchemas,
	): CollectionTemplateIssue[];
	validateCollection(
		collection: Collection,
		cited: CitedSchemas,
	): CollectionTemplateIssue[];
	resolveCollectionText(
		template: string,
		collection: Collection,
		context: CollectionRenderContext,
		cited: CitedSchemas,
	): string;
}

/** The `$id` a schema cites: the part before `#` of each absolute `$ref`. */
export function citedSchemaIds(schema: unknown): string[] {
	const ids = new Set<string>();
	const visit = (value: unknown): void => {
		if (Array.isArray(value)) {
			for (const item of value) visit(item);
			return;
		}
		if (value === null || typeof value !== "object") return;
		for (const [key, item] of Object.entries(value)) {
			if (key === "$ref" && typeof item === "string") {
				const id = item.split("#")[0] ?? "";
				if (/^[a-z][a-z0-9+.-]*:/i.test(id)) ids.add(id);
			} else visit(item);
		}
	};
	visit(schema);
	return [...ids];
}

/** The schemas `schema` cites, directly or through others, as `read` finds
 * them by `$id`; a citation `read` does not find is left out. */
export function citedSchemasFrom(
	schema: CollectionSchema,
	read: (id: string) => CollectionSchema | null | undefined,
): Map<string, CollectionSchema> {
	const cited = new Map<string, CollectionSchema>();
	const own = typeof schema.$id === "string" ? schema.$id : null;
	const pending = citedSchemaIds(schema);
	for (let id = pending.shift(); id !== undefined; id = pending.shift()) {
		if (id === own || cited.has(id)) continue;
		const found = read(id);
		if (!found) continue;
		cited.set(id, found);
		pending.push(...citedSchemaIds(found));
	}
	return cited;
}

/** `citedSchemasFrom` for a reading that waits, such as a Store. */
export async function loadCitedSchemas(
	schema: CollectionSchema,
	read: (id: string) => Promise<CollectionSchema | null>,
): Promise<Map<string, CollectionSchema>> {
	const cited = new Map<string, CollectionSchema>();
	const own = typeof schema.$id === "string" ? schema.$id : null;
	const pending = citedSchemaIds(schema);
	for (let id = pending.shift(); id !== undefined; id = pending.shift()) {
		if (id === own || cited.has(id)) continue;
		const found = await read(id);
		if (!found) continue;
		cited.set(id, found);
		pending.push(...citedSchemaIds(found));
	}
	return cited;
}

/** A validator with its own Ajv instance; one per library. A schema is
 * compiled once per content: read again, it reuses its compiled form; changed
 * under the same `$id`, it replaces it, with the schemas that refer to it. */
export function createCollectionValidator(
	options: { compiledSchemaLimit?: number } = {},
): CollectionValidator {
	const ajv = new Ajv({ allErrors: true, strict: false });
	const compile = createSchemaCompiler(
		ajv,
		options.compiledSchemaLimit ?? COMPILED_SCHEMA_LIMIT,
	);
	const validateCollection = (
		collection: Collection,
		cited: CitedSchemas,
	): CollectionTemplateIssue[] => {
		const schemaIssues = validateCollectionSchema(ajv, collection.schema);
		if (schemaIssues.length > 0) return schemaIssues;
		const validate = compile(collection.schema, cited);
		return collection.members.flatMap((member) =>
			validateCollectionMember(ajv, member, validate),
		);
	};
	const validateCollectionTemplate = (
		template: string,
		collection: Collection,
		cited: CitedSchemas,
	): CollectionTemplateIssue[] => [
		...validateCollection(collection, cited),
		...validateTemplatePlaceholders(template, collection),
	];
	return {
		validateCollection,
		validateCollectionTemplate,
		resolveCollectionText(template, collection, context, cited) {
			const issues = [
				...validateCollectionTemplate(template, collection, cited),
				...validateCollectionMember(
					ajv,
					context.member,
					compile(collection.schema, cited),
				),
			];
			if (issues.length > 0) {
				throw new Error(formatCollectionTemplateIssues(issues));
			}
			return resolveValidatedCollectionText(template, collection, context);
		},
	};
}

/**
 * Wrap each placeholder in a marker `<span>` so UIs can style them. With a
 * `collection`, `data-collection-bound` reflects whether the placeholder will
 * actually resolve against its schema (unknown fields marked "false");
 * without one, any well-formed field placeholder counts as bound.
 */
export function markCollectionPlaceholders(
	template: string,
	collection?: Collection,
): string {
	const parsed = parseTemplate(template);
	if (parsed.error) throw new Error(parsed.error);
	const occurrences = (parsed.tokens ?? [])
		.flatMap((token) => collectionPlaceholderOccurrences(template, token))
		.filter((occurrence) => !isInsideHtmlTag(template, occurrence.start));
	return insertCollectionPlaceholderMarkers(
		template,
		occurrences,
		collection ? collectionProperties(collection.schema) : null,
	);
}

export function escapeCollectionValue(value: string): string {
	return Mustache.escape(value);
}

export function formatCollectionTemplateIssues(
	issues: readonly CollectionTemplateIssue[],
): string {
	return issues.map((issue) => issue.message).join("\n");
}

export function listCollectionFields(
	collection: Collection,
): CollectionField[] {
	const required = new Set(
		Array.isArray(collection.schema.required)
			? collection.schema.required.filter(
					(key): key is string => typeof key === "string",
				)
			: [],
	);
	return [...collectionProperties(collection.schema)].map(
		([key, property]) => ({
			key,
			title: propertyTitle(property),
			type: propertyType(property),
			required: required.has(key),
		}),
	);
}

export function summarizeCollection(collection: Collection): CollectionSummary {
	return {
		name: collection.name,
		description: collection.description,
		fieldCount: listCollectionFields(collection).length,
		memberCount: collection.members.length,
	};
}

function validateTemplatePlaceholders(
	template: string,
	collection: Collection,
): CollectionTemplateIssue[] {
	const parsed = parseTemplate(template);
	if (parsed.error) {
		return [
			{
				code: "invalidTemplate",
				message: parsed.error,
			},
		];
	}
	const properties = collectionProperties(collection.schema);
	return (parsed.tokens ?? []).flatMap((token) =>
		validateTemplateToken(template, token, properties),
	);
}

function validateTemplateToken(
	template: string,
	token: TemplateToken,
	properties: ReadonlyMap<string, unknown>,
): CollectionTemplateIssue[] {
	if (token[0] === "text" || token[0] === "!") return [];
	if (token[0] !== collectionValueToken) {
		return [createUnsupportedTokenIssue(template, token)];
	}
	if (isInsideHtmlTag(template, token[2])) {
		return [createAttributePlaceholderIssue(template, token)];
	}
	return collectionPlaceholderOccurrences(template, token).flatMap(
		(occurrence) => validateTemplatePlaceholder(occurrence, properties),
	);
}

function validateTemplatePlaceholder(
	occurrence: CollectionPlaceholderOccurrence,
	properties: ReadonlyMap<string, unknown>,
): CollectionTemplateIssue[] {
	if (!occurrence.placeholder) {
		return [createInvalidPlaceholderIssue(occurrence)];
	}
	if (occurrence.placeholder.kind === "generatedValue") {
		return [];
	}
	const property = properties.get(occurrence.placeholder.field);
	if (property === undefined) {
		return [createUnknownFieldIssue(occurrence, occurrence.placeholder.field)];
	}
	if (isInlineRenderableProperty(property)) return [];
	return [
		createUnsupportedFieldIssue(occurrence, occurrence.placeholder.field),
	];
}

type CompiledSchema = ReturnType<Ajv["compile"]>;

/** How many compiled collection schemas a library keeps, as many as the
 * JSON Schema validators of json-schema-validators.ts. */
const COMPILED_SCHEMA_LIMIT = 256;

interface SchemaEntry {
	text: string;
	/** The `$id` the schema is registered under in Ajv, if any. */
	id: string | null;
	/** The `$id` the schema cites. */
	cites: string[];
	/** Its compiled form; absent while it is only registered as cited. */
	validate?: CompiledSchema;
}

/** Compile a collection schema in `ajv` once per content, with the schemas it
 * cites registered first. A schema is known, and registered in `ajv`, by its
 * `$id`, or by its text without one. A cited schema whose text changed, or
 * that its library no longer holds, leaves `ajv` with every schema that cites
 * it, directly or through others. At most `limit` schemas are kept: beyond
 * it, the least recently used ones leave `ajv` the same way and are compiled
 * again when they are needed. */
function createSchemaCompiler(
	ajv: Ajv,
	limit: number,
): (schema: CollectionSchema, cited: CitedSchemas) => CompiledSchema {
	const entries = new Map<string, SchemaEntry>();
	const forget = (key: string): void => {
		const entry = entries.get(key);
		if (!entry) return;
		entries.delete(key);
		ajv.removeSchema(entry.id ?? entry.validate?.schema ?? key);
		if (entry.id === null) return;
		for (const [other, dependent] of [...entries])
			if (dependent.cites.includes(entry.id)) forget(other);
	};
	const touch = (key: string, entry: SchemaEntry): void => {
		entries.delete(key);
		entries.set(key, entry);
	};
	const dropStale = (
		schema: CollectionSchema,
		id: string | null,
		wanted: ReadonlyMap<string, CollectionSchema>,
	): void => {
		for (const other of [schema, ...wanted.values()].flatMap(citedSchemaIds))
			if (other !== id && !wanted.has(other)) forget(other);
		for (const [other, found] of wanted)
			if (entries.get(other)?.text !== JSON.stringify(found)) forget(other);
	};
	const registerCited = (wanted: ReadonlyMap<string, CollectionSchema>) => {
		for (const [other, found] of wanted) {
			const known = entries.get(other);
			if (known) touch(other, known);
			else {
				ajv.addSchema(found, other);
				entries.set(other, {
					text: JSON.stringify(found),
					id: other,
					cites: citedSchemaIds(found),
				});
			}
		}
	};
	const compileOwn = (
		schema: CollectionSchema,
		text: string,
		id: string | null,
	): CompiledSchema => {
		const key = id ?? text;
		if (entries.get(key)?.text !== text) forget(key);
		const entry = entries.get(key);
		let validate = entry?.validate;
		if (!validate) {
			try {
				validate = compileEntry(ajv, schema, id, !entry);
			} catch (error) {
				entries.delete(key);
				throw error;
			}
		}
		entries.delete(key);
		entries.set(key, { text, id, cites: citedSchemaIds(schema), validate });
		return validate;
	};
	const evictBeyondLimit = (kept: string): void => {
		for (const oldest of [...entries.keys()]) {
			if (entries.size <= limit) break;
			if (oldest !== kept) forget(oldest);
		}
	};
	return (schema, cited) => {
		const text = JSON.stringify(schema);
		const id = typeof schema.$id === "string" ? schema.$id : null;
		const wanted = citedSchemasFrom(schema, (other) => cited.get(other));
		dropStale(schema, id, wanted);
		registerCited(wanted);
		const validate = compileOwn(schema, text, id);
		evictBeyondLimit(id ?? text);
		return validate;
	};
}

/** Compile `schema`; one with an `$id` is registered under it first unless
 * it already is, and leaves `ajv` again when its compilation fails. */
function compileEntry(
	ajv: Ajv,
	schema: CollectionSchema,
	id: string | null,
	register: boolean,
): CompiledSchema {
	if (id === null) return ajv.compile(schema);
	if (register) ajv.addSchema(schema, id);
	try {
		const validate = ajv.getSchema(id);
		if (!validate) throw new Error(`Schema "${id}" is not registered.`);
		return validate;
	} catch (error) {
		ajv.removeSchema(id);
		throw error;
	}
}

function validateCollectionSchema(
	ajv: Ajv,
	schema: CollectionSchema,
): CollectionTemplateIssue[] {
	const issues: CollectionTemplateIssue[] = [];
	if (!ajv.validateSchema(schema)) {
		issues.push({
			code: "invalidSchema",
			message: ajv.errorsText(ajv.errors),
		});
	}
	if (schema.type !== "object") {
		issues.push({
			code: "invalidSchema",
			message: "Collection schema must describe an object.",
		});
	}
	for (const key of collectionProperties(schema).keys()) {
		if (!fieldKeyPattern.test(key)) {
			issues.push({
				code: "invalidField",
				field: key,
				message: `Invalid collection field "${key}".`,
			});
		}
	}
	return issues;
}

function validateCollectionMember(
	ajv: Ajv,
	member: CollectionMember,
	validate: ReturnType<Ajv["compile"]>,
): CollectionTemplateIssue[] {
	if (validate(member.data)) return [];
	return [
		{
			code: "invalidMember",
			memberId: member.id,
			message: `Collection member "${member.id}" does not match schema: ${ajv.errorsText(validate.errors)}`,
		},
	];
}

function createInvalidPlaceholderIssue(
	occurrence: CollectionPlaceholderOccurrence,
): CollectionTemplateIssue {
	if (looksLikeGeneratedPlaceholder(occurrence.name)) {
		return {
			code: "unknownGeneratedValue",
			placeholder: occurrence.raw,
			start: occurrence.start,
			end: occurrence.end,
			message: `Unknown generated value "${occurrence.name}".`,
		};
	}
	return {
		code: "malformedPlaceholder",
		placeholder: occurrence.raw,
		start: occurrence.start,
		end: occurrence.end,
		message: `Malformed placeholder "${occurrence.raw}".`,
	};
}

function createUnknownFieldIssue(
	occurrence: CollectionPlaceholderOccurrence,
	field: string,
): CollectionTemplateIssue {
	return {
		code: "unknownCollectionField",
		placeholder: occurrence.raw,
		field,
		start: occurrence.start,
		end: occurrence.end,
		message: `Unknown collection field "${field}".`,
	};
}

function createUnsupportedFieldIssue(
	occurrence: CollectionPlaceholderOccurrence,
	field: string,
): CollectionTemplateIssue {
	return {
		code: "unsupportedCollectionField",
		placeholder: occurrence.raw,
		field,
		start: occurrence.start,
		end: occurrence.end,
		message: `Collection field "${field}" cannot be rendered as an inline placeholder.`,
	};
}

function resolveValidatedCollectionText(
	template: string,
	collection: Collection,
	context: CollectionRenderContext,
): string {
	return Mustache.render(template, collectionRenderView(collection, context));
}

function collectionRenderView(
	collection: Collection,
	context: CollectionRenderContext,
): Record<string, unknown> {
	const view: Record<string, unknown> = {};
	for (const [key, property] of collectionProperties(collection.schema)) {
		if (!isInlineRenderableProperty(property)) continue;
		view[key] = renderableCollectionValue(context.member.data[key]);
	}
	view.page = { number: context.pageNumber, total: context.pageTotal };
	view.member = { number: context.memberNumber, total: context.memberTotal };
	return view;
}

function renderableCollectionValue(value: unknown): string | number | boolean {
	if (value === null || value === undefined) return "";
	if (
		typeof value === "string" ||
		typeof value === "number" ||
		typeof value === "boolean"
	) {
		return value;
	}
	throw new Error(
		"Collection value cannot be rendered as an inline placeholder.",
	);
}

function collectionPlaceholderOccurrences(
	template: string,
	token: TemplateToken,
): CollectionPlaceholderOccurrence[] {
	if (token[0] !== collectionValueToken) return [];
	const name = token[1];
	const start = token[2];
	const end = token[3];
	return [
		{
			raw: template.slice(start, end),
			name,
			start,
			end,
			placeholder: parseCollectionPlaceholderName(name) ?? undefined,
		},
	];
}

function createUnsupportedTokenIssue(
	template: string,
	token: TemplateToken,
): CollectionTemplateIssue {
	const start = token[2];
	const end = token[3];
	return {
		code: "unsupportedTemplateFeature",
		placeholder: template.slice(start, end),
		start,
		end,
		message: `Unsupported collection template feature "${template.slice(start, end)}".`,
	};
}

function createAttributePlaceholderIssue(
	template: string,
	token: TemplateToken,
): CollectionTemplateIssue {
	const start = token[2];
	const end = token[3];
	return {
		code: "placeholderInAttribute",
		placeholder: template.slice(start, end),
		start,
		end,
		message: `Collection placeholder "${template.slice(start, end)}" cannot be placed in an HTML attribute.`,
	};
}

function isGeneratedPlaceholder(name: string): name is GeneratedPlaceholder {
	return generatedPlaceholderSet.has(name);
}

function looksLikeGeneratedPlaceholder(name: string): boolean {
	return name.startsWith("page.") || name.startsWith("member.");
}

function parseTemplate(template: string): {
	tokens?: TemplateSpans;
	error?: string;
} {
	try {
		return { tokens: Mustache.parse(template) };
	} catch (error) {
		return { error: error instanceof Error ? error.message : String(error) };
	}
}

function collectionProperties(
	schema: CollectionSchema,
): ReadonlyMap<string, unknown> {
	if (!schema.properties || typeof schema.properties !== "object") {
		return new Map();
	}
	return new Map(Object.entries(schema.properties));
}

function isInlineRenderableProperty(property: unknown): boolean {
	if (!property || typeof property !== "object") return false;
	const type = (property as { type?: unknown }).type;
	if (typeof type === "string") return scalarJsonTypes.has(type);
	if (Array.isArray(type)) {
		return type.some(
			(entry) => typeof entry === "string" && scalarJsonTypes.has(entry),
		);
	}
	return false;
}

function propertyTitle(property: unknown): string | undefined {
	if (!property || typeof property !== "object") return undefined;
	const title = (property as { title?: unknown }).title;
	return typeof title === "string" ? title : undefined;
}

function propertyType(property: unknown): string {
	if (!property || typeof property !== "object") return "unknown";
	const type = (property as { type?: unknown }).type;
	if (typeof type === "string") return type;
	if (Array.isArray(type))
		return type.filter((entry) => typeof entry === "string").join("|");
	return "unknown";
}

function insertCollectionPlaceholderMarkers(
	template: string,
	occurrences: readonly CollectionPlaceholderOccurrence[],
	properties: ReadonlyMap<string, unknown> | null,
): string {
	let marked = template;
	for (const occurrence of [...occurrences].sort((a, b) => b.start - a.start)) {
		marked =
			marked.slice(0, occurrence.start) +
			collectionPlaceholderMarker(occurrence, properties) +
			marked.slice(occurrence.end);
	}
	return marked;
}

function collectionPlaceholderMarker(
	occurrence: CollectionPlaceholderOccurrence,
	properties: ReadonlyMap<string, unknown> | null,
): string {
	const kind = occurrence.placeholder?.kind ?? "unknown";
	const bound = placeholderResolves(occurrence, properties) ? "true" : "false";
	return `<span ${collectionPlaceholderAttribute}="${escapeAttribute(occurrence.name)}" ${collectionPlaceholderKindAttribute}="${kind}" ${collectionPlaceholderBoundAttribute}="${bound}">${escapeCollectionValue(occurrence.raw)}</span>`;
}

/** Whether the placeholder will produce a value at render time. */
function placeholderResolves(
	occurrence: CollectionPlaceholderOccurrence,
	properties: ReadonlyMap<string, unknown> | null,
): boolean {
	if (!occurrence.placeholder) return false;
	if (occurrence.placeholder.kind === "generatedValue") return true;
	if (!properties) return true;
	const property = properties.get(occurrence.placeholder.field);
	return property !== undefined && isInlineRenderableProperty(property);
}

function escapeAttribute(value: string): string {
	return Mustache.escape(value);
}

function isInsideHtmlTag(template: string, position: number): boolean {
	return (
		template.lastIndexOf("<", position) > template.lastIndexOf(">", position)
	);
}
