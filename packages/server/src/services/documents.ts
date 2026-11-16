/**
 * documents — in-memory document registry backed by a Store.
 *
 * Hydrated at startup via `loadAll()`. Subsequent lookups hit the cached Map;
 * `resolveOrLoad()` transparently falls back to the store for lazy access.
 * Mutations go through `persist()` — handlers never call the store directly.
 *
 * View helpers (`lightView`, `charteCss`) live here because they're the only
 * domain consumers of the document → store projection for UI + email/PDF
 * rendering. Plugins resolve `documents` from the container and call these
 * rather than each inlining their own copy.
 */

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
	/** Persist the cached instance to the store. No-op if the doc is not cached. */
	persist(name: string): Promise<void>;
	/** Delete from store + cache. Structured Workspace ownership is protected. */
	delete(
		name: string,
		opts?: { allowStructuredWorkspace?: boolean },
	): Promise<boolean>;
	/**
	 * Pin a cached document to the top of document lists. Each pin is stamped
	 * strictly after every existing pin; an already pinned document keeps its
	 * place. Returns null when the document is not cached.
	 */
	pin(name: string): Promise<Document | null>;
	/** Remove a cached document's pin. Returns null when the document is not cached. */
	unpin(name: string): Promise<Document | null>;
	/** Rename while preserving the stable document identity and related state. */
	rename(name: string, newName: string): Promise<void>;
	/** Atomically move every cached document in one category subtree. */
	moveCategory(
		source: string,
		destination: string,
	): Promise<{
		moved: Document[];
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
	/** Raw access to the backing map. */
	all(): Map<string, Document>;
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
	cache: Map<string, Document>,
	store: Store,
	source: string,
	destination: string,
): Promise<{
	moved: Document[];
	lockedDocName?: string;
	ownedDocName?: string;
}> {
	const affected = [...cache.values()].filter(
		(doc) => doc.category === source || doc.category.startsWith(`${source}/`),
	);
	const locked = affected.find((doc) => doc.meta?.locked === true);
	if (locked) return { moved: [], lockedDocName: locked.name };
	const owned = affected.find((doc) => doc.meta.structuredWorkspace);
	if (owned) return { moved: [], ownedDocName: owned.name };
	const previousCategories = affected.map((doc) => doc.category);
	for (const doc of affected) {
		const suffix = doc.category.slice(source.length);
		doc.category = `${destination}${suffix}`;
	}
	try {
		await store.saveDocs(affected);
	} catch (error) {
		for (const [index, doc] of affected.entries()) {
			doc.category = previousCategories[index] ?? doc.category;
		}
		throw error;
	}
	return { moved: affected };
}

async function deleteDocument(
	cache: Map<string, Document>,
	store: Store,
	name: string,
	allowStructuredWorkspace = false,
): Promise<boolean> {
	const document = cache.get(name) ?? (await store.loadOne(name));
	if (
		document &&
		!allowStructuredWorkspace &&
		isStructuredWorkspaceOwned(document)
	) {
		return false;
	}
	await store.deleteDoc(name);
	cache.delete(name);
	return true;
}

async function listDocumentSummaries(
	cache: Map<string, Document>,
	store: Store,
	includeWorkspaceDocuments = false,
): Promise<DocSummary[]> {
	const summaries = await store.listDocumentSummaries({
		withStructuredWorkspaceDocuments: includeWorkspaceDocuments,
	});
	if (includeWorkspaceDocuments) {
		const items = [...cache.values()].filter(
			(document) => document.meta.structuredWorkspace?.role === "item",
		);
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

function nextPinTimestamp(cache: Map<string, Document>): string {
	let latest = 0;
	for (const document of cache.values()) {
		if (!document.pinnedAt) continue;
		latest = Math.max(latest, Date.parse(document.pinnedAt) || 0);
	}
	return new Date(Math.max(Date.now(), latest + 1)).toISOString();
}

async function setDocumentPin(
	cache: Map<string, Document>,
	store: Store,
	name: string,
	pinned: boolean,
): Promise<Document | null> {
	const document = cache.get(name);
	if (!document) return null;
	if (pinned === Boolean(document.pinnedAt)) return document;
	const pinnedAt = pinned ? nextPinTimestamp(cache) : null;
	await store.setDocumentPin(name, pinnedAt);
	document.pinnedAt = pinnedAt;
	return document;
}

export function createDocuments({ store }: DocumentsDeps): Documents {
	const cache = new Map<string, Document>();

	return {
		async loadAll() {
			for (const d of await store.loadAll({ withoutItemDocuments: true })) {
				normalizeCanvas(d.canvas);
				cache.set(d.name, d);
			}
		},
		resolve(name) {
			return cache.get(name) ?? null;
		},
		async resolveOrLoad(name) {
			const cached = cache.get(name);
			if (cached) return cached;
			const loaded = await store.loadOne(name);
			const raced = cache.get(name);
			if (raced) return raced;
			if (loaded) {
				normalizeCanvas(loaded.canvas);
				cache.set(loaded.name, loaded);
			}
			return loaded ?? null;
		},
		async nameTaken(name) {
			return (
				cache.has(name) ||
				(await store.loadStructuredWorkspaceItemByDocumentName(name)) !== null
			);
		},
		async resolveById(id) {
			const cached = [...cache.values()].find((doc) => doc.id === id);
			if (cached) return cached;
			const loaded = await store.loadById(id);
			const raced = loaded ? cache.get(loaded.name) : undefined;
			if (raced?.id === id) return raced;
			if (loaded) {
				normalizeCanvas(loaded.canvas);
				cache.set(loaded.name, loaded);
			}
			return loaded ?? null;
		},
		async persist(name) {
			const d = cache.get(name);
			if (!d) return;
			normalizeDocumentDataModel(d);
			try {
				for (const page of d.pages) {
					await validateStateTemplateUpdate(d, store, page);
				}
				await store.saveDoc(d);
			} catch (error) {
				await restoreCachedDocument(cache, store, name);
				throw error;
			}
		},
		async pin(name) {
			return await setDocumentPin(cache, store, name, true);
		},
		async unpin(name) {
			return await setDocumentPin(cache, store, name, false);
		},
		async delete(name, opts) {
			return await deleteDocument(
				cache,
				store,
				name,
				opts?.allowStructuredWorkspace,
			);
		},
		async rename(name, newName) {
			const d = cache.get(name);
			if (!d) return;
			await store.renameDoc(name, newName);
			cache.delete(name);
			d.name = newName;
			cache.set(newName, d);
		},
		async moveCategory(source, destination) {
			return await moveDocumentCategory(cache, store, source, destination);
		},
		async list(options) {
			return await listDocumentSummaries(
				cache,
				store,
				options?.includeWorkspaceDocuments,
			);
		},
		all() {
			return cache;
		},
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

function isStructuredWorkspaceOwned(document: Document): boolean {
	return Boolean(document.meta.structuredWorkspace);
}

async function restoreCachedDocument(
	cache: Map<string, Document>,
	store: Store,
	name: string,
): Promise<void> {
	const stored = await store.loadOne(name);
	if (!stored) {
		cache.delete(name);
		return;
	}
	normalizeCanvas(stored.canvas);
	cache.set(name, stored);
}
