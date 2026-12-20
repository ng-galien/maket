/**
 * documents — a bounded cache of documents backed by a Store.
 *
 * The cache starts empty. A lookup reads a document absent from memory in
 * the Store, in the turn of its queue, so that no copy older than a write
 * ever enters the cache. The cache keeps at most `DOCUMENT_CACHE_SIZE`
 * documents nothing holds and releases the least recently used ones; a
 * document a modification in queue, an exclusive operation or a broadcast
 * holds stays in memory. Every modification of a document goes through
 * `change()`, which runs the modifications of one document one after
 * another, each on the current document; `exclusive()` runs an operation
 * that writes several documents in the Store while no other modification
 * runs.
 *
 * View helpers (`lightView`, `charteCss`) live here because they're the only
 * domain consumers of the document → store projection for UI + email/PDF
 * rendering. Plugins resolve `documents` from the container and call these
 * rather than each inlining their own copy.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import type { Charte, Document, Store } from "@maket/store";
import { charteFontImport, charteToCSS } from "../lib/charte-css.js";
import type { DocSummary } from "../types.js";
import { normalizeCanvas, normalizeDocumentDataModel } from "../types.js";
import { type Config, DEFAULT_DOCUMENT_CACHE_SIZE } from "./config.js";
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
	/** Lookup by name, reading the Store on a miss and caching the hit. */
	resolveOrLoad(name: string): Promise<Document | null>;
	/** Whether a new or renamed document may not take `name`: a document
	 * bears it, or a Structured Workspace item reserves it for the document
	 * that will render it, opened or not. */
	nameTaken(name: string): Promise<boolean>;
	/** Lookup by stable id, reading the Store on a miss and caching the hit. */
	resolveById(id: string): Promise<Document | null>;
	/**
	 * Run `use` on the cached document `name`, read from the Store when it is
	 * not in memory, and keep it in memory until `use` ends: the document a
	 * broadcast sends is the one modifications change in place. `use`
	 * receives null when no document bears the name.
	 */
	hold<T>(
		name: string,
		use: (document: Document | null) => Promise<T>,
	): Promise<T>;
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
	/**
	 * Make the page at `pageIndex` the active page of the document, in its
	 * queue, written to the Store without changing its last save. Returns
	 * "page-missing" when the current document has no such page, null when
	 * the document is unknown.
	 */
	focus(
		name: string,
		pageIndex: number,
	): Promise<Document | "page-missing" | null>;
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
	 * linked reader), also the Structured Workspace documents that are not
	 * item documents. */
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
	config?: Pick<Config, "DOCUMENT_CACHE_SIZE">;
}

/** The cached documents, by name in order of use, with the name of each
 * identifier. */
interface Registry {
	get(name: string): Document | undefined;
	byId(id: string): Document | undefined;
	/** Mark the document as the most recently used. */
	touch(document: Document): void;
	set(document: Document): void;
	delete(name: string): void;
	/** Release the least recently used documents `releasable` lets go until
	 * at most `bound` remain. */
	trim(bound: number, releasable: (document: Document) => boolean): void;
}

function createRegistry(): Registry {
	const byName = new Map<string, Document>();
	const nameOfId = new Map<string, string>();
	const remove = (name: string) => {
		const document = byName.get(name);
		if (!document) return;
		byName.delete(name);
		if (nameOfId.get(document.id) === name) nameOfId.delete(document.id);
	};
	return {
		get: (name) => byName.get(name),
		byId(id) {
			const name = nameOfId.get(id);
			return name === undefined ? undefined : byName.get(name);
		},
		touch(document) {
			if (byName.get(document.name) !== document) return;
			byName.delete(document.name);
			byName.set(document.name, document);
		},
		set(document) {
			const previous = byName.get(document.name);
			if (previous && previous.id !== document.id) nameOfId.delete(previous.id);
			const formerName = nameOfId.get(document.id);
			if (formerName !== undefined && formerName !== document.name)
				byName.delete(formerName);
			byName.delete(document.name);
			byName.set(document.name, document);
			nameOfId.set(document.id, document.name);
		},
		delete: remove,
		trim(bound, releasable) {
			if (byName.size <= bound) return;
			for (const [name, document] of byName) {
				if (byName.size <= bound) return;
				if (releasable(document)) remove(name);
			}
		},
	};
}

/** One chain of modifications per document identifier. */
interface Queues {
	run<T>(id: string, task: () => Promise<T>): Promise<T>;
	/** Whether a task waits or runs in the queue of `id`. */
	busy(id: string): boolean;
}

function createQueues(idle: () => void): Queues {
	const tails = new Map<string, Promise<unknown>>();
	return {
		run(id, task) {
			const previous = tails.get(id) ?? Promise.resolve();
			const next = previous.then(task, task);
			const tail: Promise<void> = next.then(forgetTail, forgetTail);
			function forgetTail() {
				if (tails.get(id) !== tail) return;
				tails.delete(id);
				idle();
			}
			tails.set(id, tail);
			return next;
		},
		busy: (id) => tails.has(id),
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
	/** Whether an exclusive operation runs or waits to run. */
	closed(): boolean;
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

function createGate(reopened: () => void): Gate {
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
		closed: () => closed !== null,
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
			const gate = Promise.withResolvers<void>();
			closed = gate.promise;
			const open = gate.resolve;
			const token: ExclusiveToken = { open: true, written: new Set() };
			try {
				if (active > 0) {
					const waitForDrain = Promise.withResolvers<void>();
					drained = waitForDrain.resolve;
					await waitForDrain.promise;
				}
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
				reopened();
			}
		},
	};
}

/** The token of a task running in the queue of a document; `open` turns
 * false at its end. */
interface TurnToken {
	open: boolean;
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
// The library list assembles the stored summaries and the charte colors.
async function listDocumentSummaries(
	store: Store,
	includeWorkspaceDocuments = false,
): Promise<DocSummary[]> {
	const summaries = await store.listDocumentSummaries({
		withStructuredWorkspaceDocuments: includeWorkspaceDocuments,
	});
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

/** Put the stored copy of `name` back in memory; when the Store cannot be
 * read either, the document stays released and the next lookup reads it. */
async function restoreCachedDocument(
	registry: Registry,
	store: Store,
	name: string,
): Promise<void> {
	await refreshDocuments(registry, store, [name]).catch(() => {});
}

/** The cache, its queues, its admission and its holds. */
interface Cache {
	registry: Registry;
	gate: Gate;
	/** Run `task` in a turn of the queue of the document `id`, admitted by
	 * the gate, or at once inside an exclusive operation. */
	turn<T>(id: string, task: () => Promise<T>): Promise<T>;
	/** The document `id` as the Store holds it, read inside a turn. */
	inTurn(id: string): Promise<Document | null>;
	/** The identifier of the document `name`, without reading its pages. */
	idOf(name: string): Promise<string | null>;
	/** Refuse a lookup or a modification asked during a modification. */
	guard(what: string): void;
	hold(document: Document): void;
	release(document: Document): void;
	trim(): void;
}

function createCache(store: Store, bound: number): Cache {
	const registry = createRegistry();
	const holds = new Map<string, number>();
	const turns = new AsyncLocalStorage<TurnToken>();
	let gate: Gate;
	const releasable = (document: Document) =>
		!queues.busy(document.id) && !holds.has(document.id);
	const trim = () => {
		if (gate.closed()) return;
		registry.trim(bound, releasable);
	};
	const queues = createQueues(trim);
	gate = createGate(trim);
	const keep = (loaded: Document | null): Document | null => {
		if (!loaded) return null;
		const raced = registry.byId(loaded.id);
		if (raced) return raced;
		normalizeCanvas(loaded.canvas);
		registry.set(loaded);
		trim();
		return loaded;
	};
	return {
		registry,
		gate,
		async turn(id, task) {
			return await gate.admit(async () => {
				if (gate.inside()) return await task();
				return await queues.run(id, async () => {
					const token: TurnToken = { open: true };
					try {
						return await turns.run(token, task);
					} finally {
						token.open = false;
					}
				});
			});
		},
		async inTurn(id) {
			const cached = registry.byId(id);
			if (cached) {
				registry.touch(cached);
				return cached;
			}
			return keep(await store.loadById(id));
		},
		async idOf(name) {
			const cached = registry.get(name);
			if (cached) return cached.id;
			const [reference] = await store.loadDocumentReferences({
				names: [name],
			});
			return reference?.id ?? null;
		},
		guard(what) {
			if (turns.getStore()?.open === true && !gate.inside())
				throw new Error(
					`Documents: "${what}" was asked during a modification of another document; a modification reads and writes only the document of its queue.`,
				);
		},
		hold(document) {
			holds.set(document.id, (holds.get(document.id) ?? 0) + 1);
		},
		release(document) {
			const count = (holds.get(document.id) ?? 1) - 1;
			if (count > 0) holds.set(document.id, count);
			else holds.delete(document.id);
			trim();
		},
		trim,
	};
}

/** The document a lookup reads: the cached one, or the stored one read in
 * the turn of its queue. */
interface Lookup {
	byName(name: string): Promise<Document | null>;
	byId(id: string): Promise<Document | null>;
}

function createLookup(cache: Cache): Lookup {
	const { registry } = cache;
	const byId = async (id: string) => {
		const cached = registry.byId(id);
		if (cached) {
			registry.touch(cached);
			return cached;
		}
		return await cache.turn(id, () => cache.inTurn(id));
	};
	return {
		async byName(name) {
			const cached = registry.get(name);
			if (cached) {
				registry.touch(cached);
				return cached;
			}
			const id = await cache.idOf(name);
			if (id === null) return null;
			const document = await byId(id);
			return document?.name === name ? document : null;
		},
		byId,
	};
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
	cache: Cache,
	store: Store,
	borne: (name: string) => Promise<boolean>,
): Writer {
	const { registry, gate } = cache;
	const inQueue = async <T>(
		target: string | Pick<Document, "id">,
		task: (document: Document) => Promise<T>,
	): Promise<{ value: T } | null> => {
		const id =
			typeof target === "string" ? await cache.idOf(target) : target.id;
		if (id === null) return null;
		return await cache.turn(id, async () => {
			const document = await cache.inTurn(id);
			return document ? { value: await task(document) } : null;
		});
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
			const created = await gate.admit(async () => {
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
			cache.trim();
			return created;
		},
		exclusive: (operation) =>
			gate.exclusive(operation, (written) =>
				refreshDocuments(registry, store, written).catch(() => {}),
			),
		record: (name) => gate.record(name),
	};
}

async function refreshDocuments(
	registry: Registry,
	store: Store,
	names: ReadonlyArray<string | StoredRename>,
): Promise<void> {
	let failure: { error: unknown } | null = null;
	for (const entry of names) {
		const [from, to] =
			typeof entry === "string" ? [entry, entry] : [entry.from, entry.to];
		const cached = registry.get(from);
		if (!cached) continue;
		registry.delete(from);
		let stored: Document | null;
		try {
			stored = await store.loadOne(to);
		} catch (error) {
			failure ??= { error };
			continue;
		}
		if (!stored) continue;
		normalizeCanvas(stored.canvas);
		registry.set(Object.assign(cached, stored));
	}
	if (failure) throw failure.error;
}

// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
// The documents service composes its cache, its lookup and its writer.
export function createDocuments(deps: DocumentsDeps): Documents {
	const store = deps.store;
	const cache = createCache(
		store,
		deps.config?.DOCUMENT_CACHE_SIZE ?? DEFAULT_DOCUMENT_CACHE_SIZE,
	);
	const { registry } = cache;
	const lookup = createLookup(cache);
	const borne = async (name: string) =>
		registry.get(name) !== undefined ||
		(await store.loadDocumentReferences({ names: [name] })).length > 0;
	const nameTaken = async (name: string) =>
		(await borne(name)) ||
		(await store.loadStructuredWorkspaceItemByDocumentName(name)) !== null;
	const writer = createWriter(cache, store, borne);
	const setPin = async (name: string, pinned: boolean) => {
		cache.guard(pinned ? "pin" : "unpin");
		return (
			(
				await writer.queued(name, async (document) => {
					if (pinned === Boolean(document.pinnedAt)) return document;
					const pinnedAt = pinned ? await nextPinTimestamp(store) : null;
					await store.setDocumentPin(document.name, pinnedAt);
					document.pinnedAt = pinnedAt;
					return document;
				})
			)?.value ?? null
		);
	};

	return {
		async resolveOrLoad(name) {
			cache.guard("resolveOrLoad");
			return await lookup.byName(name);
		},
		nameTaken,
		async resolveById(id) {
			cache.guard("resolveById");
			return await lookup.byId(id);
		},
		async hold(name, use) {
			cache.guard("hold");
			let held = registry.get(name) ?? null;
			if (held) {
				registry.touch(held);
				cache.hold(held);
			} else {
				const id = await cache.idOf(name);
				held =
					id === null
						? null
						: await cache.turn(id, async () => {
								const document = await cache.inTurn(id);
								if (document?.name !== name) return null;
								cache.hold(document);
								return document;
							});
			}
			if (!held) return await use(null);
			try {
				return await use(held);
			} finally {
				cache.release(held);
			}
		},
		async change(target, mutate) {
			cache.guard("change");
			return await writer.change(target, mutate);
		},
		async create(document, options) {
			cache.guard("create");
			return await writer.create(document, options?.validate !== false);
		},
		exclusive: (operation) => writer.exclusive(operation),
		refresh: (names) => refreshDocuments(registry, store, names),
		pin: (name) => setPin(name, true),
		unpin: (name) => setPin(name, false),
		async focus(name, pageIndex) {
			cache.guard("focus");
			const focused = await writer.queued(
				name,
				async (document): Promise<Document | "page-missing"> => {
					if (pageIndex < 0 || pageIndex >= document.pages.length)
						return "page-missing";
					writer.record(document.name);
					await store.setDocumentActivePage(document.name, pageIndex);
					document.activePage = pageIndex;
					return document;
				},
			);
			return focused?.value ?? null;
		},
		async delete(name, opts) {
			cache.guard("delete");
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
			cache.guard("rename");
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
		async moveCategory(source, destination) {
			cache.guard("moveCategory");
			return await writer.exclusive(() =>
				moveDocumentCategory(registry, store, source, destination),
			);
		},
		list: (options) =>
			listDocumentSummaries(store, options?.includeWorkspaceDocuments),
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
