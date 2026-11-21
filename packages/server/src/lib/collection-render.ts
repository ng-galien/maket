import {
	type CitedSchemas,
	type Collection,
	type CollectionValidator,
	createCollectionValidator,
	formatCollectionTemplateIssues,
	type PageCollectionCursor,
} from "@maket/shared";
import type { Document, Page } from "@maket/store";

export type CollectionRenderMode = "template" | "rendered" | "all";

export interface CollectionRenderSelection {
	mode: CollectionRenderMode;
	memberId?: string | null;
}

export interface CollectionRenderOptions {
	/** Per-page selection keyed by page id — the cursor-accurate form; two
	 * pages bound to the same collection can render differently. Takes
	 * precedence over `collections`. */
	pages?: Record<string, CollectionRenderSelection>;
	/** Per-collection selection keyed by collection name (legacy client
	 * `collection_preview` payloads). */
	collections?: Record<string, CollectionRenderSelection>;
}

/**
 * Build per-page render options from the server-owned cursors so exports
 * show exactly what the preview shows. `force` overrides the cursor mode
 * (explicit "all rows" / "current row" / "template" export choices).
 */
export async function cursorRenderOptions(
	doc: Document,
	resolveCursor: (
		docName: string,
		pageIndex: number,
	) => Promise<PageCollectionCursor | null>,
	force?: CollectionRenderMode,
): Promise<CollectionRenderOptions> {
	const pages: Record<string, CollectionRenderSelection> = {};
	for (const [index, page] of doc.pages.entries()) {
		if (!page.collection?.name) continue;
		const cursor = await resolveCursor(doc.name, index);
		if (!cursor) continue;
		pages[page.id] = { mode: force ?? cursor.mode, memberId: cursor.memberId };
	}
	return { pages };
}

export function renderCollectionDocument(
	doc: Document,
	collections: ReadonlyMap<string, Collection>,
	options: CollectionRenderOptions = {},
	validator: CollectionValidator = createCollectionValidator(),
	cited: ReadonlyMap<string, CitedSchemas> = new Map(),
): Document {
	const entries = expandRenderEntries(
		doc,
		collections,
		validator,
		options,
		cited,
	);
	const pageTotal = entries.length;
	return {
		...doc,
		pages: entries.map((entry, index) =>
			renderEntryPage(validator, entry, index + 1, pageTotal, cited),
		),
		activePage: Math.min(doc.activePage, Math.max(entries.length - 1, 0)),
	};
}

function expandRenderEntries(
	doc: Document,
	collections: ReadonlyMap<string, Collection>,
	validator: CollectionValidator,
	options: CollectionRenderOptions,
	cited: ReadonlyMap<string, CitedSchemas>,
): RenderEntry[] {
	const entries: RenderEntry[] = [];
	for (const page of doc.pages) {
		if (!page.collection) {
			entries.push({ kind: "static", page });
			continue;
		}
		const collection = collections.get(page.collection.name);
		if (!collection) {
			throw new Error(`Collection "${page.collection.name}" not found.`);
		}
		const issues = validator.validateCollectionTemplate(
			page.html ?? "",
			collection,
			cited.get(collection.name) ?? new Map(),
		);
		if (issues.length > 0) {
			throw new Error(formatCollectionTemplateIssues(issues));
		}
		const members = [...collection.members].sort(
			(a, b) => a.position - b.position,
		);
		entries.push(...collectionEntries(page, collection, members, options));
	}
	return entries;
}

function collectionEntries(
	page: Page,
	collection: Collection,
	members: readonly Collection["members"][number][],
	options: CollectionRenderOptions,
): RenderEntry[] {
	const selection =
		options.pages?.[page.id] ?? options.collections?.[collection.name];
	if (selection?.mode === "template") return [{ kind: "static", page }];
	if (selection?.mode === "rendered") {
		return selectedMemberEntries(page, collection, members, selection.memberId);
	}
	return members.map((member, index) =>
		collectionEntry(page, collection, member, index, members.length),
	);
}

function selectedMemberEntries(
	page: Page,
	collection: Collection,
	members: readonly Collection["members"][number][],
	memberId: string | null | undefined,
): RenderEntry[] {
	const index = members.findIndex((member) => member.id === memberId);
	if (index < 0) {
		throw new Error(
			`Collection member "${memberId ?? ""}" not found in "${collection.name}".`,
		);
	}
	const member = members[index];
	return member
		? [collectionEntry(page, collection, member, index, members.length)]
		: [];
}

function collectionEntry(
	page: Page,
	collection: Collection,
	member: Collection["members"][number],
	memberIndex: number,
	memberTotal: number,
): CollectionRenderEntry {
	return {
		kind: "collection",
		page,
		collection,
		member,
		memberNumber: memberIndex + 1,
		memberTotal,
	};
}

function renderEntryPage(
	validator: CollectionValidator,
	entry: RenderEntry,
	pageNumber: number,
	pageTotal: number,
	cited: ReadonlyMap<string, CitedSchemas>,
): Page {
	if (entry.kind === "static") return { ...entry.page };
	return {
		...entry.page,
		id: `${entry.page.id}:${entry.collection.name}:${entry.member.id}`,
		name: `${entry.page.name ?? "Page"} - ${entry.memberNumber}`,
		html: entry.page.html
			? validator.resolveCollectionText(
					entry.page.html,
					entry.collection,
					{
						member: entry.member,
						memberNumber: entry.memberNumber,
						memberTotal: entry.memberTotal,
						pageNumber,
						pageTotal,
					},
					cited.get(entry.collection.name) ?? new Map(),
				)
			: undefined,
	};
}

type RenderEntry = StaticRenderEntry | CollectionRenderEntry;

interface StaticRenderEntry {
	kind: "static";
	page: Page;
}

interface CollectionRenderEntry {
	kind: "collection";
	page: Page;
	collection: Collection;
	member: Collection["members"][number];
	memberNumber: number;
	memberTotal: number;
}
