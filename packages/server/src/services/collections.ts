import {
	type CitedSchemas,
	type Collection,
	type CollectionField,
	type CollectionMember,
	type CollectionSchema,
	type CollectionSummary,
	type CollectionTemplateIssue,
	type CollectionValidator,
	createCollectionValidator,
	listCollectionFields,
	loadCitedSchemas,
	MessageError,
	summarizeCollection,
} from "@maket/shared";
import type { Document, Store } from "@maket/store";
import type { Bus } from "./bus.js";
import type { Documents } from "./documents.js";

export interface Collections {
	list(): Promise<CollectionSummary[]>;
	loadAll(): Promise<Collection[]>;
	resolve(name: string): Promise<Collection | null>;
	create(
		name: string,
		schema: CollectionSchema,
		description?: string,
	): Promise<Collection>;
	save(collection: Collection): Promise<void>;
	validateSchema(
		name: string,
		schema: CollectionSchema,
	): Promise<CollectionSchemaValidation>;
	changeSchema(
		name: string,
		schema: CollectionSchema,
	): Promise<CollectionSchemaValidation>;
	addRow(
		name: string,
		data: Record<string, unknown>,
		id?: string,
	): Promise<Collection>;
	updateRow(
		name: string,
		id: string,
		data: Record<string, unknown>,
	): Promise<Collection>;
	deleteRow(name: string, id: string): Promise<Collection>;
	delete(name: string): Promise<boolean>;
	fields(name: string): Promise<CollectionField[]>;
	bindPage(
		docName: string,
		pageIndex: number,
		collectionName: string,
	): Promise<Document>;
	clearPageBinding(docName: string, pageIndex: number): Promise<Document>;
	referencedBy(docs: readonly Document[]): Promise<Collection[]>;
	/** The schemas `schema` cites in the library, directly or through others. */
	citedSchemas(schema: CollectionSchema): Promise<CitedSchemas>;
	/** The collections of the library that `collections` cite, directly or
	 * through others, besides `collections` themselves. */
	citedBy(collections: readonly Collection[]): Promise<Collection[]>;
}

export interface CollectionSchemaValidation {
	valid: boolean;
	issues: CollectionTemplateIssue[];
}

export interface CollectionsDeps {
	bus: Bus;
	documents: Documents;
	store: Store;
	/** The validator of the library; a new one when absent (tests). */
	collectionValidator?: CollectionValidator;
}

export function createCollections(input: CollectionsDeps): Collections {
	const fallback = createCollectionValidator();
	const deps: CollectionsDeps = Object.create(input, {
		collectionValidator: {
			get: () => input.collectionValidator ?? fallback,
		},
	});
	return {
		async list() {
			return (await deps.store.loadAllCollections()).map(summarizeCollection);
		},
		async loadAll() {
			return await deps.store.loadAllCollections();
		},
		async resolve(name) {
			return await deps.store.loadCollection(name);
		},
		async create(name, schema, description) {
			return await createCollection(deps, name, schema, description);
		},
		async save(collection) {
			await persistCollection(deps, collection);
		},
		async validateSchema(name, schema) {
			return await validateCollectionSchemaChange(deps, name, schema);
		},
		async changeSchema(name, schema) {
			return await changeCollectionSchema(deps, name, schema);
		},
		async addRow(name, data, id) {
			return await addCollectionRow(deps, name, data, id);
		},
		async updateRow(name, id, data) {
			return await updateCollectionRow(deps, name, id, data);
		},
		async deleteRow(name, id) {
			return await deleteCollectionRow(deps, name, id);
		},
		async delete(name) {
			return await deleteCollection(deps, name);
		},
		async fields(name) {
			return listCollectionFields(await resolveRequiredCollection(deps, name));
		},
		async bindPage(docName, pageIndex, collectionName) {
			return await updatePageBinding(deps, docName, pageIndex, collectionName);
		},
		async clearPageBinding(docName, pageIndex) {
			return await updatePageBinding(deps, docName, pageIndex, null);
		},
		async referencedBy(docs) {
			return await referencedBy(deps, docs);
		},
		async citedSchemas(schema) {
			return await citedSchemasOf(deps, schema);
		},
		async citedBy(collections) {
			return await citedCollections(deps, collections);
		},
	};
}

async function persistCollection(
	{ bus, store }: CollectionsDeps,
	collection: Collection,
): Promise<void> {
	await store.saveCollection(collection);
	await bus.emit("collection:saved", { name: collection.name });
	await bus.emit("toast", {
		key: "toast_collection_saved",
		params: { name: collection.name },
		level: "success",
	});
}

async function resolveRequiredCollection(
	{ store }: CollectionsDeps,
	name: string,
): Promise<Collection> {
	const collection = await store.loadCollection(name);
	if (!collection)
		throw new MessageError(
			`Collection "${name}" not found.`,
			"msg_collection_not_found",
			{ name },
		);
	return collection;
}

async function createCollection(
	deps: CollectionsDeps,
	name: string,
	schema: CollectionSchema,
	description?: string,
): Promise<Collection> {
	const collection = { name, description, schema, members: [] };
	await persistCollection(deps, collection);
	return collection;
}

async function validateCollectionSchemaChange(
	deps: CollectionsDeps,
	name: string,
	schema: CollectionSchema,
): Promise<CollectionSchemaValidation> {
	const collection = await resolveRequiredCollection(deps, name);
	const validator = deps.collectionValidator ?? createCollectionValidator();
	const issues = validator.validateCollection(
		{ ...collection, schema },
		await citedSchemasOf(deps, schema),
	);
	return { valid: issues.length === 0, issues };
}

async function changeCollectionSchema(
	deps: CollectionsDeps,
	name: string,
	schema: CollectionSchema,
): Promise<CollectionSchemaValidation> {
	const result = await validateCollectionSchemaChange(deps, name, schema);
	if (!result.valid) return result;
	await persistCollection(deps, {
		...(await resolveRequiredCollection(deps, name)),
		schema,
	});
	return result;
}

async function addCollectionRow(
	deps: CollectionsDeps,
	name: string,
	data: Record<string, unknown>,
	id?: string,
): Promise<Collection> {
	const collection = await resolveRequiredCollection(deps, name);
	const member = collectionMember(collection, data, id);
	const next = { ...collection, members: [...collection.members, member] };
	await persistCollection(deps, next);
	return next;
}

async function updateCollectionRow(
	deps: CollectionsDeps,
	name: string,
	id: string,
	data: Record<string, unknown>,
): Promise<Collection> {
	const collection = await resolveRequiredCollection(deps, name);
	assertExistingRow(collection, id);
	const next = {
		...collection,
		members: collection.members.map((member) =>
			member.id === id ? { ...member, data } : member,
		),
	};
	await persistCollection(deps, next);
	return next;
}

async function deleteCollectionRow(
	deps: CollectionsDeps,
	name: string,
	id: string,
): Promise<Collection> {
	const collection = await resolveRequiredCollection(deps, name);
	assertExistingRow(collection, id);
	const members = collection.members
		.filter((member) => member.id !== id)
		.toSorted((a, b) => a.position - b.position)
		.map((member, position) => ({ ...member, position }));
	const next = { ...collection, members };
	await persistCollection(deps, next);
	return next;
}

async function deleteCollection(
	{ bus, store }: CollectionsDeps,
	name: string,
): Promise<boolean> {
	const references = [
		...new Set(
			(await store.listPageCollectionBindings({ collection: name })).map(
				(binding) => binding.documentName,
			),
		),
	].toSorted();
	if (references.length > 0) {
		throw new MessageError(
			`Collection "${name}" is used by ${references.join(", ")}. Unbind it before deleting.`,
			"msg_collection_in_use",
			{ name, documents: references.join(", ") },
		);
	}
	const deleted = await store.deleteCollection(name);
	if (deleted) {
		await bus.emit("collection:deleted", { name });
		await bus.emit("toast", {
			key: "toast_collection_deleted",
			params: { name },
			level: "success",
		});
	}
	return deleted;
}

async function updatePageBinding(
	deps: CollectionsDeps,
	docName: string,
	pageIndex: number,
	collectionName: string | null,
): Promise<Document> {
	const notFound = () =>
		new MessageError(
			`Document "${docName}" not found.`,
			"msg_document_not_found",
			{ name: docName },
		);
	const pageNotFound = () =>
		new MessageError(`Page ${pageIndex + 1} not found.`, "msg_page_not_found", {
			page: pageIndex + 1,
		});
	const seen = await deps.documents.resolveOrLoad(docName);
	if (!seen) throw notFound();
	const pageId = seen.pages[pageIndex]?.id;
	if (!pageId) throw pageNotFound();
	if (collectionName && seen.dataModel === "state") throw stateBacked(seen);
	if (collectionName) await resolveRequiredCollection(deps, collectionName);
	const outcome = await deps.documents.change(seen, (doc) => {
		const page = doc.pages.find((candidate) => candidate.id === pageId);
		if (!page) throw pageNotFound();
		if (collectionName && doc.dataModel === "state") throw stateBacked(doc);
		if (collectionName) {
			page.collection = { name: collectionName };
			doc.dataModel = "collection";
		} else {
			delete page.collection;
			if (!doc.pages.some((candidate) => candidate.collection)) {
				doc.dataModel = "static";
			}
		}
	});
	if (!outcome.ok) throw notFound();
	await deps.bus.emit("document:saved", { docName: outcome.document.name });
	return outcome.document;
}

function stateBacked(doc: Document): MessageError {
	return new MessageError(
		`Document "${doc.name}" is state-backed and cannot bind a collection.`,
		"msg_collection_on_state_document",
		{ name: doc.name },
	);
}

async function referencedBy(
	deps: CollectionsDeps,
	docs: readonly Document[],
): Promise<Collection[]> {
	const names = new Set<string>();
	for (const doc of docs) {
		for (const page of doc.pages) {
			if (page.collection?.name) names.add(page.collection.name);
		}
	}
	const collections: Collection[] = [];
	for (const name of names)
		collections.push(await resolveRequiredCollection(deps, name));
	return collections;
}

async function citedSchemasOf(
	{ store }: CollectionsDeps,
	schema: CollectionSchema,
): Promise<CitedSchemas> {
	return await loadCitedSchemas(
		schema,
		async (id) => (await store.loadCollectionSchema(id))?.schema ?? null,
	);
}

async function citedCollections(
	{ store }: CollectionsDeps,
	collections: readonly Collection[],
): Promise<Collection[]> {
	const listed = new Set(collections.map((collection) => collection.name));
	const found = new Map<string, Collection>();
	const read = async (id: string) =>
		await readCitedCollection(store, id, listed, found);
	for (const collection of collections)
		await loadCitedSchemas(collection.schema, read);
	return [...found.values()];
}

/** The schema with the `$id` `id` in the library; its collection joins
 * `found` unless `listed` names it. */
async function readCitedCollection(
	store: Store,
	id: string,
	listed: ReadonlySet<string>,
	found: Map<string, Collection>,
): Promise<CollectionSchema | null> {
	const entry = await store.loadCollectionSchema(id);
	if (!entry) return null;
	if (!listed.has(entry.name) && !found.has(entry.name)) {
		const collection = await store.loadCollection(entry.name);
		if (collection) found.set(collection.name, collection);
	}
	return entry.schema;
}

function collectionMember(
	collection: Collection,
	data: Record<string, unknown>,
	id?: string,
): CollectionMember {
	const memberId = id ?? nextMemberId(collection);
	if (collection.members.some((member) => member.id === memberId)) {
		throw new Error(
			`Row "${memberId}" already exists in collection "${collection.name}".`,
		);
	}
	return {
		id: memberId,
		position: nextMemberPosition(collection),
		data,
	};
}

function assertExistingRow(collection: Collection, id: string): void {
	if (!collection.members.some((member) => member.id === id)) {
		throw new Error(
			`Row "${id}" not found in collection "${collection.name}".`,
		);
	}
}

function nextMemberPosition(collection: Collection): number {
	if (collection.members.length === 0) return 0;
	return Math.max(...collection.members.map((member) => member.position)) + 1;
}

function nextMemberId(collection: Collection): string {
	let index = collection.members.length + 1;
	let id = `member_${index}`;
	while (collection.members.some((member) => member.id === id)) {
		index += 1;
		id = `member_${index}`;
	}
	return id;
}
