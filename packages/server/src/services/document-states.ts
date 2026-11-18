import {
	applyJsonPatch,
	type DocumentStateData,
	type DocumentStateRevision,
	type DocumentStateSchema,
	isTerminalJsonValue,
	type JsonPatchOperation,
	MessageError,
	parseJsonPointer,
	readJsonPointer,
	renderDocumentStatePage,
	validateDocumentState,
	validateDocumentStatePageTemplate,
} from "@maket/shared";
import type {
	Document,
	DocumentStateRepository,
	DocumentStateRetentionChange,
	Page,
	StoredDocumentState,
} from "@maket/store";
import { assertStateMermaidSources } from "../lib/state-mermaid.js";
import type { Bus } from "./bus.js";
import type { Documents } from "./documents.js";

export interface DocumentStateView {
	definition: StoredDocumentState;
	current: DocumentStateRevision;
}

export interface DocumentStates {
	initialize(
		docName: string,
		schema: DocumentStateSchema,
		data: DocumentStateData,
	): Promise<DocumentStateView>;
	get(docName: string): Promise<DocumentStateView | null>;
	/** The current revision alone, frozen and shared between callers: read
	 * it, never mutate it. Null when the document has no state. */
	current(docName: string): Promise<DocumentStateRevision | null>;
	update(
		docName: string,
		expectedRevision: number,
		data: DocumentStateData,
	): Promise<DocumentStateRevision>;
	patch(
		docName: string,
		expectedRevision: number,
		operations: JsonPatchOperation[],
	): Promise<DocumentStateRevision>;
	patchTerminal(
		docName: string,
		expectedRevision: number,
		operation: Extract<JsonPatchOperation, { op: "replace" | "add" }>,
	): Promise<DocumentStateRevision>;
	/** The refusals of `patchTerminal`, without writing. */
	checkTerminal(
		docName: string,
		operation: Extract<JsonPatchOperation, { op: "replace" | "add" }>,
	): Promise<void>;
	/**
	 * Make the state a mirror of an item held elsewhere: one revision numbered
	 * like the source revision, no history. Nothing is written, and nothing
	 * emitted, when the mirror already holds that revision, schema and data.
	 */
	mirror(
		docName: string,
		revision: number,
		schema: DocumentStateSchema,
		data: DocumentStateData,
		options?: { announce?: boolean },
	): Promise<DocumentStateRevision>;
	changeSchema(
		docName: string,
		expectedRevision: number,
		schema: DocumentStateSchema,
		data?: DocumentStateData,
	): Promise<DocumentStateRevision>;
	/** Validate a state schema and data against the document, rendered with
	 * `pages` in place of its own when given. */
	validateSchema(
		docName: string,
		schema: DocumentStateSchema,
		data?: DocumentStateData,
		pages?: Page[],
	): Promise<void>;
	history(docName: string): Promise<DocumentStateRevision[]>;
	revision(
		docName: string,
		revision: number,
	): Promise<DocumentStateRevision | null>;
	restore(
		docName: string,
		revision: number,
		expectedRevision: number,
	): Promise<DocumentStateRevision>;
	/** Keep `retention` previous revisions besides the current one; null keeps all. */
	setRetention(
		docName: string,
		retention: number | null,
	): Promise<DocumentStateRetentionChange>;
}

export interface DocumentStatesDeps {
	bus: Bus;
	documents: Documents;
	store: DocumentStateRepository;
}

/** Validate one prospective page before any state-template HTML is persisted. */
export async function validateStateTemplateUpdate(
	doc: Document,
	store: DocumentStateRepository,
	page: Page,
): Promise<void> {
	if (doc.dataModel !== "state") {
		if (page.html !== undefined && page.jsonForms !== undefined) {
			throw new Error(
				"Embedded JSON Forms requires document state. Initialize state before attaching the form.",
			);
		}
		return;
	}
	const definition = await store.loadDocumentState(doc.id);
	const current = await store.loadCurrentDocumentState(doc.id);
	if (!definition || !current) {
		throw new MessageError(
			`Document "${doc.name}" has no state.`,
			"msg_document_no_state",
			{ name: doc.name },
		);
	}
	validateDocumentStatePageTemplate(page);
	renderDocumentStatePage(page, current.data, { schema: current.schema });
}

export function createDocumentStates(deps: DocumentStatesDeps): DocumentStates {
	const currents = new Map<string, DocumentStateRevision>();
	async function currentRevision(
		documentId: string,
	): Promise<DocumentStateRevision | null> {
		const number =
			await deps.store.loadCurrentDocumentStateRevisionNumber(documentId);
		if (number === null) {
			currents.delete(documentId);
			return null;
		}
		const cached = currents.get(documentId);
		if (cached?.revision === number) return cached;
		const current = await deps.store.loadCurrentDocumentState(documentId);
		if (current) currents.set(documentId, deepFreeze(current));
		else currents.delete(documentId);
		return current;
	}
	return {
		async initialize(docName, schema, data) {
			const doc = await requiredDocument(deps.documents, docName);
			assertInitializableState(doc, schema, data);
			const current = await deps.store.initializeDocumentState(
				doc.id,
				schema,
				data,
			);
			await markStateBacked(deps.documents, doc);
			await emitStateChanged(
				deps.bus,
				doc.name,
				current.revision,
				[""],
				true,
				true,
			);
			const definition = await deps.store.loadDocumentState(doc.id);
			if (!definition) throw new Error("Document state was not persisted.");
			return { definition, current };
		},
		async current(docName) {
			const doc = await requiredDocument(deps.documents, docName);
			return doc.dataModel === "state" ? await currentRevision(doc.id) : null;
		},
		async get(docName) {
			const doc = await requiredDocument(deps.documents, docName);
			const definition = await deps.store.loadDocumentState(doc.id);
			if (!definition) return null;
			const current = await currentRevision(doc.id);
			if (!current)
				throw new MessageError(
					"Document state has no revision.",
					"msg_state_no_revision",
					{ name: docName },
				);
			return { definition, current };
		},
		async update(docName, expectedRevision, data) {
			const { doc, current } = await requiredState(deps, docName);
			assertValidState(current.schema, data);
			assertStateMermaidSources(current.schema, data, current.data);
			assertRenderableStateTemplates(doc, current.schema, data);
			const revision = await deps.store.appendDocumentStateRevision(
				doc.id,
				expectedRevision,
				data,
			);
			await emitStateChanged(deps.bus, doc.name, revision.revision, [""]);
			return revision;
		},
		async patch(docName, expectedRevision, operations) {
			return await patchState(deps, docName, expectedRevision, operations);
		},
		async patchTerminal(docName, expectedRevision, operation) {
			await assertTerminalPatch(deps, docName, operation);
			return await patchState(deps, docName, expectedRevision, [operation]);
		},
		async checkTerminal(docName, operation) {
			await assertTerminalPatch(deps, docName, operation);
		},
		async mirror(docName, revision, schema, data, options) {
			const doc = await requiredDocument(deps.documents, docName);
			const current =
				doc.dataModel === "state" ? await currentRevision(doc.id) : null;
			if (
				current?.revision === revision &&
				JSON.stringify(current.schema) === JSON.stringify(schema) &&
				JSON.stringify(current.data) === JSON.stringify(data)
			)
				return current;
			const attached = doc.dataModel !== "state";
			const mirrored = await deps.store.mirrorDocumentState(
				doc.id,
				revision,
				schema,
				data,
			);
			currents.delete(doc.id);
			await markStateBacked(deps.documents, doc);
			if (options?.announce === false) return mirrored;
			await emitStateChanged(
				deps.bus,
				doc.name,
				mirrored.revision,
				[""],
				attached || JSON.stringify(current?.schema) !== JSON.stringify(schema),
				attached,
			);
			return mirrored;
		},
		async changeSchema(docName, expectedRevision, schema, data) {
			const { doc, current } = await requiredState(deps, docName);
			const nextData = data ?? current.data;
			assertValidState(schema, nextData);
			assertStateMermaidSources(schema, nextData);
			assertRenderableStateTemplates(doc, schema, nextData);
			const revision = await deps.store.replaceDocumentStateSchema(
				doc.id,
				expectedRevision,
				schema,
				nextData,
			);
			await emitStateChanged(deps.bus, doc.name, revision.revision, [""], true);
			return revision;
		},
		async validateSchema(docName, schema, data, pages) {
			const { doc, current } = await requiredState(deps, docName);
			const nextData = data ?? current.data;
			assertValidState(schema, nextData);
			assertStateMermaidSources(schema, nextData);
			assertRenderableStateTemplates(
				pages ? { ...doc, pages } : doc,
				schema,
				nextData,
			);
		},
		async history(docName) {
			const { doc } = await requiredState(deps, docName);
			return await deps.store.loadDocumentStateHistory(doc.id);
		},
		async revision(docName, revision) {
			const { doc } = await requiredState(deps, docName);
			return await deps.store.loadDocumentStateRevision(doc.id, revision);
		},
		async restore(docName, revision, expectedRevision) {
			const { doc } = await requiredState(deps, docName);
			const source = await deps.store.loadDocumentStateRevision(
				doc.id,
				revision,
			);
			if (!source) {
				throw new MessageError(
					`Document state revision ${revision} not found for "${doc.name}".`,
					"msg_state_revision_not_found",
					{ revision, name: doc.name },
				);
			}
			assertValidState(source.schema, source.data);
			assertStateMermaidSources(source.schema, source.data);
			assertRenderableStateTemplates(doc, source.schema, source.data);
			const restored = await deps.store.replaceDocumentStateSchema(
				doc.id,
				expectedRevision,
				source.schema,
				source.data,
			);
			await emitStateChanged(deps.bus, doc.name, restored.revision, [""], true);
			return restored;
		},
		async setRetention(docName, retention) {
			const { doc } = await requiredState(deps, docName);
			if (
				retention !== null &&
				(!Number.isInteger(retention) || retention < 0)
			) {
				throw new MessageError(
					"Revision retention must be a non-negative integer or null.",
					"msg_state_invalid",
				);
			}
			const change = await deps.store.setDocumentStateRetention(
				doc.id,
				retention,
			);
			await deps.bus.emit("document-state:retention-changed", {
				docName: doc.name,
				retention: change.state.retention,
				pruned: change.pruned,
			});
			return change;
		},
	};
}

async function assertTerminalPatch(
	deps: DocumentStatesDeps,
	docName: string,
	operation: Extract<JsonPatchOperation, { op: "replace" | "add" }>,
): Promise<void> {
	if (operation.path === "") {
		throw new MessageError(
			"The document-state root is not an editable terminal.",
			"msg_state_root_not_terminal",
		);
	}
	const { doc, current } = await requiredState(deps, docName);
	const previous =
		operation.op === "add"
			? missingTerminal(current.data, operation.path)
			: readJsonPointer(current.data, operation.path);
	if (
		(operation.op === "replace" && !isTerminalJsonValue(previous)) ||
		!isTerminalJsonValue(operation.value)
	) {
		throw new MessageError(
			"Live document interactions can replace terminal JSON values only.",
			"msg_state_terminal_only",
		);
	}
	if (!activeBindingPaths(doc, current).has(operation.path)) {
		throw new MessageError(
			`Document state path "${operation.path}" is not exposed by an active document binding.`,
			"msg_state_path_not_bound",
			{ path: operation.path },
		);
	}
}

async function patchState(
	deps: DocumentStatesDeps,
	docName: string,
	expectedRevision: number,
	operations: JsonPatchOperation[],
): Promise<DocumentStateRevision> {
	if (operations.length === 0) {
		throw new Error("At least one JSON Patch operation is required.");
	}
	const { doc, current } = await requiredState(deps, docName);
	const data = applyJsonPatch(current.data, operations);
	assertStateObject(data);
	assertValidState(current.schema, data);
	assertStateMermaidSources(current.schema, data, current.data);
	assertRenderableStateTemplates(doc, current.schema, data);
	const revision = await deps.store.appendDocumentStateRevision(
		doc.id,
		expectedRevision,
		data,
	);
	await emitStateChanged(
		deps.bus,
		doc.name,
		revision.revision,
		changedPointers(operations),
	);
	return revision;
}

function deepFreeze<T>(value: T): T {
	if (typeof value !== "object" || value === null || Object.isFrozen(value))
		return value;
	for (const child of Object.values(value)) deepFreeze(child);
	return Object.freeze(value);
}

/** Record in the document that the Store now holds its state: the change
 * goes through the document's queue, after any modification queued before
 * it, so that none writes the document back without its state. */
async function markStateBacked(
	documents: Documents,
	doc: Document,
): Promise<void> {
	if (doc.dataModel === "state" && documents.resolve(doc.name) === doc) return;
	await documents.change(doc.name, (current) => {
		current.dataModel = "state";
	});
}

async function requiredDocument(documents: Documents, docName: string) {
	const doc = await documents.resolveOrLoad(docName);
	if (!doc)
		throw new MessageError(
			`Document "${docName}" not found.`,
			"msg_document_not_found",
			{ name: docName },
		);
	return doc;
}

async function requiredState(deps: DocumentStatesDeps, docName: string) {
	const doc = await requiredDocument(deps.documents, docName);
	if (doc.dataModel !== "state") {
		throw new MessageError(
			`Document "${doc.name}" has no state.`,
			"msg_document_no_state",
			{ name: doc.name },
		);
	}
	const definition = await deps.store.loadDocumentState(doc.id);
	if (!definition)
		throw new MessageError(
			`Document "${doc.name}" has no state.`,
			"msg_document_no_state",
			{ name: doc.name },
		);
	const current = await deps.store.loadCurrentDocumentState(doc.id);
	if (!current)
		throw new MessageError(
			`Document "${doc.name}" has no state revision.`,
			"msg_state_no_revision",
			{ name: doc.name },
		);
	return { doc, definition, current };
}

function assertInitializableState(
	doc: Document,
	schema: DocumentStateSchema,
	data: DocumentStateData,
): void {
	if (doc.dataModel !== "static") {
		throw new Error(
			`Document "${doc.name}" uses the ${doc.dataModel} data model.`,
		);
	}
	assertValidStateTemplates(doc);
	assertValidState(schema, data);
	assertStateMermaidSources(schema, data);
	assertRenderableStateTemplates(doc, schema, data);
}

function assertValidState(
	schema: DocumentStateSchema,
	data: DocumentStateData,
): void {
	const issues = validateDocumentState(schema, data);
	if (issues.length > 0)
		throw new MessageError(issues.join("\n"), "msg_state_invalid");
}

function assertValidStateTemplates(doc: Document): void {
	for (const page of doc.pages) {
		validateDocumentStatePageTemplate(page);
	}
}

function assertRenderableStateTemplates(
	doc: Document,
	schema: DocumentStateSchema,
	data: DocumentStateData,
): void {
	for (const page of doc.pages) {
		renderDocumentStatePage(page, data, { schema });
	}
}

function activeBindingPaths(
	doc: Document,
	state: DocumentStateRevision,
): Set<string> {
	return new Set(
		doc.pages.flatMap(
			(page) =>
				renderDocumentStatePage(page, state.data, {
					schema: state.schema,
				}).bindingPaths,
		),
	);
}

function assertStateObject(data: unknown): asserts data is DocumentStateData {
	if (typeof data !== "object" || data === null || Array.isArray(data)) {
		throw new MessageError(
			"Document state must remain a JSON object.",
			"msg_state_not_object",
		);
	}
}

function changedPointers(operations: JsonPatchOperation[]): string[] {
	if (
		operations.some(
			(operation) => operation.op === "remove" || operation.op === "move",
		)
	) {
		return [""];
	}
	return [
		...new Set(
			operations.flatMap((operation) =>
				"from" in operation
					? [operation.path, operation.from]
					: [operation.path],
			),
		),
	];
}

async function emitStateChanged(
	bus: Bus,
	docName: string,
	revision: number,
	paths: string[],
	schemaChanged = false,
	attached = false,
): Promise<void> {
	await bus.emit("document-state:changed", {
		docName,
		revision,
		paths,
		schemaChanged,
		attached,
	});
}

function missingTerminal(data: DocumentStateData, path: string): undefined {
	const segments = parseJsonPointer(path);
	const leaf = segments.at(-1);
	const parent = readJsonPointer(data, path.slice(0, path.lastIndexOf("/")));
	if (
		!parent ||
		typeof parent !== "object" ||
		Array.isArray(parent) ||
		leaf === undefined ||
		Object.hasOwn(parent, leaf)
	) {
		throw new MessageError(
			"Live additions require a missing object property.",
			"msg_state_terminal_only",
		);
	}
	return undefined;
}
