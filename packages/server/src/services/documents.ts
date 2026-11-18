/**
 * documents — in-memory document registry backed by a Store.
 *
 * Hydrated at startup via `loadAll()`. Lookups hit the cache and fall back
 * to the Store. Every modification of a document goes through `change()`,
 * which runs the modifications of one document one after another, each on
 * the current document; `exclusive()` runs an operation that writes several
 * documents in the Store while no other modification runs.
 *
 * View helpers (`lightView`, `charteCss`) live here because they're the only
 * domain consumers of the document → store projection for UI + email/PDF
 * rendering. Plugins resolve `documents` from the container and call these
 * rather than each inlining their own copy.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import {
	type Charte,
	type Document,
	type DocumentSummary,
	type Store,
	summarizeDocument,
} from "@maket/store";
import { charteFontImport, charteToCSS } from "../lib/charte-css.js";
import type { DocSummary } from "../types.js";
import { normalizeCanvas, normalizeDocumentDataModel } from "../types.js";
import { validateStateTemplateUpdate } from "./document-states.js";

const REFUSED: unique symbol = Symbol("refused");

/** What a modification returns to leave its document unwritten. */
export interface Refusal {
	readonly [REFUSED]: string;
}

/** Refuse a modification with the message its entry point answers. */
export function refuse(message: string): Refusal {
	return { [REFUSED]: message };
}

/** Whether a modification step returned `refuse(message)`. */
export function isRefusal(value: unknown): value is Refusal {
	return typeof value === "object" && value !== null && REFUSED in value;
}

/** A value that is not a promise: a modification runs synchronously. */
export type NotPromise<T> = T extends PromiseLike<unknown> ? never : T;

/** How a modification ended. */
export type ChangeOutcome<T> =
	| { ok: true; value: T; document: Document }
	| { ok: false; missing: true }
	| { ok: false; missing: false; message: string };

/** A rename the Store made itself, for `refresh`. */
export interface StoredRename {
	from: string;
	to: string;
}

export interface Documents {
	/** Populate the in-memory registry from the store (idempotent), without
	 * the Structured Workspace item documents: those are loaded on demand by
	 * resolveOrLoad and resolveById, and stay cached once loaded. */
	loadAll(): Promise<void>;
	/** Lookup by name. Returns null if unknown. No fallback to store. */
	resolve(name: string): Document | null;
	/** Lookup, falling back to the store on a miss and caching the hit. */
	resolveOrLoad(name: string): Promise<Document | null>;
	/** Whether a new or renamed document may not take `name`: a document
	 * bears it, or a Structured Workspace item reserves it for the document
	 * that will render it, opened or not. */
	nameTaken(name: string): Promise<boolean>;
	/** Lookup by stable id, loading and caching the document on a miss. */
	resolveById(id: string): Promise<Document | null>;
	/**
	 * Modify the document `name` once the modifications already queued on it
	 * have ended: `mutate` receives the current document, decides on it and
	 * changes it synchronously, or returns `refuse(message)` to leave it
	 * unwritten. The document is then validated and written whole; on a
	 * failure the stored copy is restored and the error is thrown. The
	 * document is named, or given as the document its caller read: a
	 * modification queued behind a rename follows it under its new name;
	 * behind a deletion it ends `missing`.
	 */
	change<T>(
		target: string | Pick<Document, "id">,
		mutate: (document: Document) => NotPromise<T> | Refusal,
	): Promise<ChangeOutcome<T>>;
	/** Write a new document to the store, then cache it. Throws when a
	 * document bears the name. `validate: false` skips the state template check of a
	 * document whose state is written right after. */
	create(
		document: Document,
		options?: { validate?: boolean },
	): Promise<Document>;
	/**
	 * Run `operation` once every modification under way has ended, holding
	 * back the modifications that arrive meanwhile until it ends. Inside the
	 * operation, `change` and `create` run at once. When it fails, the
	 * documents it wrote are refreshed from the Store before the error is
	 * thrown again.
	 */
	exclusive<T>(operation: () => Promise<T>): Promise<T>;
	/** Bring the cached copies of documents the Store wrote itself to their
	 * stored state, in place and following a rename; drop those the Store no
	 * longer has. */
	refresh(names: ReadonlyArray<string | StoredRename>): Promise<void>;
	/** Delete from store + cache, in the queue of the document: false when
	 * Structured Workspace ownership protects it, "locked" when `refuseLocked`
	 * and the current document is locked; nothing is written then. */
	delete(
		name: string,
		opts?: { allowStructuredWorkspace?: boolean; refuseLocked?: boolean },
	): Promise<boolean | "locked">;
	/**
	 * Pin a document to the top of document lists. Each pin is stamped
	 * strictly after every existing pin; an already pinned document keeps its
	 * place. Returns null when the document is unknown.
	 */
	pin(name: string): Promise<Document | null>;
	/** Remove a document's pin. Returns null when the document is unknown. */
	unpin(name: string): Promise<Document | null>;
	/** Rename while preserving the stable document identity and related
	 * state, in the queue of the document: "locked" when `refuseLocked` and
	 * the current document is locked, "missing" when it no longer exists;
	 * nothing is written then. */
	rename(
		name: string,
		newName: string,
		opts?: { refuseLocked?: boolean },
	): Promise<"renamed" | "locked" | "missing">;
	/** Atomically move every stored document in one category subtree. */
	moveCategory(
		source: string,
		destination: string,
	): Promise<{
		moved: string[];
		lockedDocName?: string;
		ownedDocName?: string;
	}>;
	/** Summaries of every stored document but the Structured Workspace item
	 * documents, read without the content of any page. When asked (the
	 * linked reader), also the Structured Workspace documents, with the item
	 * documents held in memory. */
	list(options?: {
		includeWorkspaceDocuments?: boolean;
	}): Promise<DocSummary[]>;
	/**
	 * Strip base64 hrefs for lighter WS payloads. `focusPage` overrides which
	 * page keeps its full element data (others get `elements: []`).
	 */
	lightView(doc: Document | null, focusPage?: number): Document | null;
	/** Resolve a doc's charte CSS (empty string if none, or on store failure). */
	charteCss(doc: Document | null): Promise<string>;
	/** Resolve a doc's persistent charte (null if none, missing, or unreadable). */
	charte(doc: Document | null): Promise<Charte | null>;
}

export interface DocumentsDeps {
	store: Store;
}

/** The cached documents, by name, with the name of each identifier. */
interface Registry {
	get(name: string): Document | undefined;
	byId(id: string): Document | undefined;
	set(document: Document): void;
	delete(name: string): void;
	itemDocuments(): Document[];
}

function createRegistry(): Registry {
	const byName = new Map<string, Document>();
	const nameOfId = new Map<string, string>();
	return {
		get: (name) => byName.get(name),
		byId(id) {
			const name = nameOfId.get(id);
			return name === undefined ? undefined : byName.get(name);
		},
		set(document) {
			const previous = byName.get(document.name);
			if (previous && previous.id !== document.id) nameOfId.delete(previous.id);
			const formerName = nameOfId.get(document.id);
			if (formerName !== undefined && formerName !== document.name)
				byName.delete(formerName);
			byName.set(document.name, document);
			nameOfId.set(document.id, document.name);
		},
		delete(name) {
			const document = byName.get(name);
			if (!document) return;
			byName.delete(name);
			if (nameOfId.get(document.id) === name) nameOfId.delete(document.id);
		},
		itemDocuments: () =>
			[...byName.values()].filter(
				(document) => document.meta.structuredWorkspace?.role === "item",
			),
	};
}

/** One chain of modifications per document identifier. */
interface Queues {
	run<T>(id: string, task: () => Promise<T>): Promise<T>;
}

function createQueues(): Queues {
	const tails = new Map<string, Promise<unknown>>();
	return {
		run(id, task) {
			const previous = tails.get(id) ?? Promise.resolve();
			const next = previous.then(task, task);
			const tail: Promise<void> = next.then(forgetTail, forgetTail);
			function forgetTail() {
				if (tails.get(id) === tail) tails.delete(id);
			}
			tails.set(id, tail);
			return next;
		},
	};
}

/** The token of a running exclusive operation; `open` turns false at its
 * end. `written` names the documents it wrote. */
interface ExclusiveToken {
	open: boolean;
	written: Set<string>;
}

/** Admission of modifications, held back while an exclusive operation runs. */
interface Gate {
	inside(): boolean;
	/** Note that the running exclusive operation wrote `name`. */
	record(name: string): void;
	admit<T>(task: () => Promise<T>): Promise<T>;
	/** Run `operation` alone; on a failure, `failed` receives the names it
	 * wrote before the error is thrown again. */
	exclusive<T>(
		operation: () => Promise<T>,
		failed: (written: string[]) => Promise<void>,
	): Promise<T>;
}

function createGate(): Gate {
	const context = new AsyncLocalStorage<ExclusiveToken>();
	let closed: Promise<void> | null = null;
	let active = 0;
	let drained: (() => void) | null = null;
	const inside = () => context.getStore()?.open === true;
	const leave = () => {
		active -= 1;
		if (active === 0 && drained) drained();
	};
	return {
		inside,
		record(name) {
			const token = context.getStore();
			if (token?.open) token.written.add(name);
		},
		async admit(task) {
			if (inside()) return await task();
			while (closed) await closed;
			active += 1;
			try {
				return await task();
			} finally {
				leave();
			}
		},
		async exclusive(operation, failed) {
			if (inside()) return await operation();
			while (closed) await closed;
			let open: () => void = () => {};
			closed = new Promise<void>((resolve) => {
				open = resolve;
			});
			const token: ExclusiveToken = { open: true, written: new Set() };
			try {
				if (active > 0)
					await new Promise<void>((resolve) => {
						drained = resolve;
					});
				drained = null;
				return await context.run(token, operation);
			} catch (error) {
				token.open = false;
				await failed([...token.written]);
				throw error;
			} finally {
				token.open = false;
				closed = null;
				open();
			}
		},
	};
}

function lightweightElements(elements: unknown[]): unknown[] {
	return elements.map((el) => {
		const e = el as { type?: string; path?: string; children?: unknown[] };
		if (e.type === "image" && e.path)
			return { ...e, href: `/assets/${e.path}` };
		if (e.type === "frame" && e.children)
			return { ...e, children: lightweightElements(e.children) };
		return el;
	});
}

async function moveDocumentCategory(
	registry: Registry,
	store: Store,
	source: string,
	destination: string,
): Promise<{
	moved: string[];
	lockedDocName?: string;
	ownedDocName?: string;
}> {
	const affected = await store.listDocumentsInCategory(source);
	const locked = affected.find((doc) => doc.locked);
	if (locked) return { moved: [], lockedDocName: locked.name };
	const owned = affected.find((doc) => doc.owner);
	if (owned) return { moved: [], ownedDocName: owned.name };
	const moves = affected.map((doc) => ({
		name: doc.name,
		category: `${destination}${doc.category.slice(source.length)}`,
	}));
	await store.setDocumentCategories(moves);
	for (const move of moves) {
		const cached = registry.get(move.name);
		if (cached) cached.category = move.category;
	}
	return { moved: moves.map((move) => move.name) };
}

// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
// The library list assembles the stored summaries, the reader's item documents and the charte colors.
async function listDocumentSummaries(
	registry: Registry,
	store: Store,
	includeWorkspaceDocuments = false,
): Promise<DocSummary[]> {
	const summaries = await store.listDocumentSummaries({
		withStructuredWorkspaceDocuments: includeWorkspaceDocuments,
	});
	if (includeWorkspaceDocuments) {
		const items = registry.itemDocuments();
		if (items.length > 0) {
			const timestamps = await store.listTimestamps();
			summaries.push(
				...items.map((document) =>
					summarizeDocument(document, timestamps.get(document.name)),
				),
			);
			summaries.sort(bySaveThenName);
		}
	}
	const charteColors = new Map<string, Promise<string | undefined>>();
	const charteColor = (name: string | undefined) => {
		if (!name) return undefined;
		let color = charteColors.get(name);
		if (!color) {
			color = primaryCharteColor(store, name);
			charteColors.set(name, color);
		}
		return color;
	};
	const list: DocSummary[] = [];
	for (const summary of summaries) {
		list.push({
			id: summary.id,
			name: summary.name,
			category: summary.category || "general",
			dataModel: summary.dataModel,
			format: summary.format as string,
			orientation: summary.orientation || "portrait",
			rating: summary.rating || 0,
			pageCount: summary.pageCount,
			charte: summary.charte,
			collectionBindings: summary.collectionBindings,
			locked: summary.locked,
			updatedAt: summary.updatedAt,
			charteColor: await charteColor(summary.charte),
			emailDraftUrl: summary.emailDraftUrl,
			emailDraftRole: summary.emailDraftRole,
			...(summary.pinnedAt ? { pinnedAt: summary.pinnedAt } : {}),
		});
	}
	return list;
}

function bySaveThenName(a: DocumentSummary, b: DocumentSummary): number {
	const [left, right] = [a.updatedAt ?? "", b.updatedAt ?? ""];
	if (left !== right) return left < right ? -1 : 1;
	return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

async function primaryCharteColor(
	store: Store,
	name: string,
): Promise<string | undefined> {
	try {
		const colors = (await store.loadCharte(name))?.tokens?.color;
		return (
			colors?.primary ??
			(colors ? Object.values(colors)[0] : undefined) ??
			undefined
		);
	} catch {
		return undefined;
	}
}

async function nextPinTimestamp(store: Store): Promise<string> {
	const latest = Date.parse((await store.latestPinnedAt()) ?? "") || 0;
	return new Date(Math.max(Date.now(), latest + 1)).toISOString();
}

/** The document a modification works on, cached once read. */
interface Lookup {
	byName(name: string): Promise<Document | null>;
	byId(id: string): Promise<Document | null>;
	idOf(name: string): Promise<string | null>;
}

function createLookup(registry: Registry, store: Store): Lookup {
	const keep = (loaded: Document | null): Document | null => {
		if (!loaded) return null;
		const raced = registry.get(loaded.name);
		if (raced?.id === loaded.id) return raced;
		normalizeCanvas(loaded.canvas);
		registry.set(loaded);
		return loaded;
	};
	return {
		async byName(name) {
			return registry.get(name) ?? keep(await store.loadOne(name));
		},
		async byId(id) {
			return registry.byId(id) ?? keep(await store.loadById(id));
		},
		async idOf(name) {
			const cached = registry.get(name);
			if (cached) return cached.id;
			const [reference] = await store.loadDocumentReferences({
				names: [name],
			});
			return reference?.id ?? null;
		},
	};
}

/** Validate and write a cached document whole; restore the stored copy and
 * rethrow on a failure. */
async function writeDocument(
	registry: Registry,
	store: Store,
	document: Document,
): Promise<void> {
	normalizeDocumentDataModel(document);
	try {
		for (const page of document.pages) {
			await validateStateTemplateUpdate(document, store, page);
		}
		await store.saveDoc(document);
	} catch (error) {
		await restoreCachedDocument(registry, store, document.name);
		throw error;
	}
}

/** The modifications of the service, each on the current document. */
interface Writer {
	change<T>(
		target: string | Pick<Document, "id">,
		mutate: (document: Document) => NotPromise<T> | Refusal,
	): Promise<ChangeOutcome<T>>;
	/** Run `task` in the queue of the document `name`; null when unknown. */
	queued<T>(
		name: string,
		task: (document: Document) => Promise<T>,
	): Promise<{ value: T } | null>;
	create(document: Document, validate: boolean): Promise<Document>;
	exclusive<T>(operation: () => Promise<T>): Promise<T>;
	/** Note a write the running exclusive operation made itself. */
	record(name: string): void;
}

function createWriter(
	registry: Registry,
	store: Store,
	lookup: Lookup,
	borne: (name: string) => Promise<boolean>,
): Writer {
	const queues = createQueues();
	const gate = createGate();
	const inQueue = async <T>(
		target: string | Pick<Document, "id">,
		task: (document: Document) => Promise<T>,
	): Promise<{ value: T } | null> => {
		const id =
			typeof target === "string" ? await lookup.idOf(target) : target.id;
		if (id === null) return null;
		const turn = async () => {
			const document = await lookup.byId(id);
			return document ? { value: await task(document) } : null;
		};
		return await gate.admit(() =>
			gate.inside() ? turn() : queues.run(id, turn),
		);
	};
	return {
		async change<T>(
			target: string | Pick<Document, "id">,
			mutate: (document: Document) => NotPromise<T> | Refusal,
		): Promise<ChangeOutcome<T>> {
			const ended = await inQueue(
				target,
				async (document): Promise<ChangeOutcome<T>> => {
					const result: unknown = mutate(document);
					if (isRefusal(result))
						return { ok: false, missing: false, message: result[REFUSED] };
					gate.record(document.name);
					await writeDocument(registry, store, document);
					return {
						ok: true,
						value: result as T,
						document,
					};
				},
			);
			return ended?.value ?? { ok: false, missing: true };
		},
		queued: inQueue,
		async create(document, validate) {
			return await gate.admit(async () => {
				if (await borne(document.name))
					throw new Error(`Document "${document.name}" already exists`);
				normalizeDocumentDataModel(document);
				if (validate)
					for (const page of document.pages)
						await validateStateTemplateUpdate(document, store, page);
				gate.record(document.name);
				await store.saveDoc(document);
				normalizeCanvas(document.canvas);
				registry.set(document);
				return document;
			});
		},
		exclusive: (operation) =>
			gate.exclusive(operation, (written) =>
				refreshDocuments(registry, store, written),
			),
		record: (name) => gate.record(name),
	};
}

async function refreshDocuments(
	registry: Registry,
	store: Store,
	names: ReadonlyArray<string | StoredRename>,
): Promise<void> {
	for (const entry of names) {
		const [from, to] =
			typeof entry === "string" ? [entry, entry] : [entry.from, entry.to];
		const cached = registry.get(from);
		if (!cached) continue;
		registry.delete(from);
		const stored = await store.loadOne(to);
		if (!stored) continue;
		normalizeCanvas(stored.canvas);
		registry.set(Object.assign(cached, stored));
	}
}

// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
// The documents service composes its registry, its lookup and its writer.
export function createDocuments({ store }: DocumentsDeps): Documents {
	const registry = createRegistry();
	const lookup = createLookup(registry, store);
	const borne = async (name: string) =>
		registry.get(name) !== undefined ||
		(await store.loadDocumentReferences({ names: [name] })).length > 0;
	const nameTaken = async (name: string) =>
		(await borne(name)) ||
		(await store.loadStructuredWorkspaceItemByDocumentName(name)) !== null;
	const writer = createWriter(registry, store, lookup, borne);
	const setPin = async (name: string, pinned: boolean) =>
		(
			await writer.queued(name, async (document) => {
				if (pinned === Boolean(document.pinnedAt)) return document;
				const pinnedAt = pinned ? await nextPinTimestamp(store) : null;
				await store.setDocumentPin(document.name, pinnedAt);
				document.pinnedAt = pinnedAt;
				return document;
			})
		)?.value ?? null;

	return {
		async loadAll() {
			for (const d of await store.loadAll({ withoutItemDocuments: true })) {
				normalizeCanvas(d.canvas);
				registry.set(d);
			}
		},
		resolve(name) {
			return registry.get(name) ?? null;
		},
		resolveOrLoad: (name) => lookup.byName(name),
		nameTaken,
		resolveById: (id) => lookup.byId(id),
		change: (target, mutate) => writer.change(target, mutate),
		create: (document, options) =>
			writer.create(document, options?.validate !== false),
		exclusive: (operation) => writer.exclusive(operation),
		refresh: (names) => refreshDocuments(registry, store, names),
		pin: (name) => setPin(name, true),
		unpin: (name) => setPin(name, false),
		async delete(name, opts) {
			const deleted = await writer.queued(
				name,
				async (document): Promise<boolean | "locked"> => {
					if (
						!opts?.allowStructuredWorkspace &&
						document.meta.structuredWorkspace
					)
						return false;
					if (opts?.refuseLocked && document.meta.locked === true)
						return "locked";
					writer.record(document.name);
					await store.deleteDoc(document.name);
					registry.delete(document.name);
					return true;
				},
			);
			return deleted?.value ?? true;
		},
		async rename(name, newName, opts) {
			const renamed = await writer.queued(name, async (document) => {
				if (opts?.refuseLocked && document.meta.locked === true)
					return "locked" as const;
				writer.record(document.name);
				writer.record(newName);
				await store.renameDoc(document.name, newName);
				registry.delete(document.name);
				document.name = newName;
				registry.set(document);
				return "renamed" as const;
			});
			return renamed?.value ?? "missing";
		},
		moveCategory: (source, destination) =>
			writer.exclusive(() =>
				moveDocumentCategory(registry, store, source, destination),
			),
		list: (options) =>
			listDocumentSummaries(
				registry,
				store,
				options?.includeWorkspaceDocuments,
			),
		lightView(doc: Document | null, focusPage?: number): Document | null {
			if (!doc) return doc;
			const focus = focusPage ?? 0;
			return {
				...doc,
				pages: doc.pages.map((p, i) => ({
					...p,
					elements: i === focus ? lightweightElements(p.elements) : [],
				})),
				activePage: focus,
			};
		},
		async charteCss(doc) {
			if (!doc?.meta?.charte) return "";
			try {
				const charte = await store.loadCharte(doc.meta.charte);
				if (!charte) return "";
				const fontImport = charteFontImport(charte);
				const css = charteToCSS(charte);
				return fontImport ? `${fontImport}\n${css}` : css;
			} catch {
				return "";
			}
		},
		async charte(doc) {
			if (!doc?.meta?.charte) return null;
			try {
				return await store.loadCharte(doc.meta.charte);
			} catch {
				return null;
			}
		},
	};
}

async function restoreCachedDocument(
	registry: Registry,
	store: Store,
	name: string,
): Promise<void> {
	const stored = await store.loadOne(name);
	if (!stored) {
		registry.delete(name);
		return;
	}
	normalizeCanvas(stored.canvas);
	registry.set(stored);
}
