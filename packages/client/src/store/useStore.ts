import {
	type AssetCategoryUpdate,
	type AssetsListItem,
	type AssetsListResponse,
	type Collection,
	type CollectionCursorMode,
	collectionCursorKey,
	DEFAULT_SETTINGS,
	type DocumentLabelPosition,
	type DocumentStateClientView,
	type PageCollectionCursor,
	type Settings,
	type StatePageProjection,
	type StructuredCollectionWindow,
	type StructuredWorkspaceRenderTarget,
	type StructuredWorkspaceView,
} from "@maket/shared";
import { create } from "zustand";
import { useShallow } from "zustand/shallow";
import { browserPath } from "../lib/browserBasePath";
import {
	applyAccentColor,
	applyColorScheme,
	normalizeAccentColor,
	resolveDarkMode,
	type ThemeMode,
} from "../lib/colorScheme";
import { beginMobileNavigation, beginMobileReturn } from "../lib/mobileHistory";
import {
	collectionHasChanged,
	sortedCollectionMembers,
} from "./collectionDraft";
import type { DocSummary, Document } from "./types";
import {
	type AnnotationCreateOutcome,
	cancelDocumentLoads,
	sendAnnotationCreate,
	sendAnnotationEdit,
	sendBackgroundLoadDoc,
	sendLoadDoc,
	sendSettings,
	wsSend,
} from "./ws";
import {
	cancelFitForWorkspaceRemoval,
	requestFit,
	setAutomaticRepositioningEnabled,
} from "./zoomBridge";

export type CollectionPreviewMode = CollectionCursorMode;
export type StateCanvasMode = "live" | "design";
export type WorkspaceView = "canvas" | "reading";

/** Apply rendered page projections. A projection carrying an id may add a
 * page the client does not hold yet; `pageCount` drops pages beyond it. */
export function projectStatePages(
	current: Document["pages"],
	projections: StatePageProjection[],
	pageCount?: number,
): Document["pages"] {
	const next = [...current];
	for (const projection of projections) {
		const page = next[projection.index];
		const identity = {
			...(projection.id ? { id: projection.id } : {}),
			...(projection.name ? { name: projection.name } : {}),
		};
		if (page) {
			next[projection.index] = { ...page, ...identity, html: projection.html };
			continue;
		}
		const model = next.at(-1);
		if (!projection.id || !model || projection.index !== next.length) continue;
		next.push({
			...model,
			...identity,
			elements: [],
			html: projection.html,
		});
	}
	return pageCount === undefined ? next : next.slice(0, Math.max(1, pageCount));
}

/** An item of a Structured Workspace the client knows by its document name:
 * pinned, in a collection window, loaded, or opened from its workspace. */
export interface KnownStructuredItem {
	workspaceId: string;
	collectionId: string;
	documentName: string;
}

const STRUCTURED_OWNERS_KEY = "maket-structured-item-owners";
const MAX_REMEMBERED_OWNERS = 200;

function rememberedOwners(): KnownStructuredItem[] {
	try {
		const parsed = JSON.parse(
			localStorage.getItem(STRUCTURED_OWNERS_KEY) ?? "[]",
		);
		return Array.isArray(parsed) ? parsed : [];
	} catch {
		return [];
	}
}

/** Remember which workspace an opened item belongs to, so a reload restores
 * it from its workspace. */
export function rememberStructuredItem(item: KnownStructuredItem): void {
	const owners = [
		item,
		...rememberedOwners().filter(
			(owner) => owner.documentName !== item.documentName,
		),
	].slice(0, MAX_REMEMBERED_OWNERS);
	try {
		localStorage.setItem(STRUCTURED_OWNERS_KEY, JSON.stringify(owners));
	} catch {}
}

export function structuredWindowKey(
	workspaceId: string,
	collectionId: string,
): string {
	return `${workspaceId}\u0000${collectionId}`;
}

/** The items the client knows, of one workspace or of every workspace. */
export function knownStructuredItems(
	state: Pick<
		StructuredWorkspaceSlice,
		"structuredWorkspaces" | "structuredWindows"
	> & { docs: Map<string, Document> },
	workspaceId?: string,
): KnownStructuredItem[] {
	const known = new Map<string, KnownStructuredItem>();
	const add = (item: KnownStructuredItem) => {
		if (workspaceId !== undefined && item.workspaceId !== workspaceId) return;
		if (!known.has(item.documentName)) known.set(item.documentName, item);
	};
	for (const doc of state.docs.values()) {
		const owner = doc.meta?.structuredWorkspace;
		if (owner?.role === "item")
			add({
				workspaceId: owner.workspaceId,
				collectionId: owner.collectionId,
				documentName: doc.name,
			});
	}
	for (const workspace of state.structuredWorkspaces)
		for (const item of workspace.pinnedItems)
			add({
				workspaceId: workspace.id,
				collectionId: item.collectionId,
				documentName: item.documentName,
			});
	for (const held of Object.values(state.structuredWindows))
		for (const item of held.items)
			add({
				workspaceId: held.workspaceId,
				collectionId: held.collectionId,
				documentName: item.documentName,
			});
	for (const owner of rememberedOwners()) add(owner);
	return [...known.values()];
}

/** The state view a state_pages message carries, else the held one. */
export function nextDocumentStateView(
	held: DocumentStateClientView | null | undefined,
	change: DocumentStateClientView | undefined,
): DocumentStateClientView | null {
	return change ?? held ?? null;
}

export function statePatchKey(docName: string, pointer: string): string {
	return `${docName}\u0000${pointer}`;
}

export function hasPendingStatePatchForDocument(
	statePatchPending: Record<string, string>,
	docName: string,
): boolean {
	const prefix = `${docName}\u0000`;
	return Object.keys(statePatchPending).some((key) => key.startsWith(prefix));
}

export interface DraftCursorOverride {
	docName: string;
	pageIndex: number;
	memberId: string;
}

export interface PendingMessage {
	id: string;
	type: "note" | "delete" | "drop-image" | "drop-text" | "classify-images";
	elementId?: string;
	docName?: string;
	pageIndex?: number;
	text?: string;
	file?: string;
	position?: string;
	ts: number;
	/** True once the person changed the text after sending it. */
	edited?: boolean;
	editedAt?: number;
}

/** Where an open message field points: an element of a page, or the page. */
export interface MessageAnchor {
	docName: string;
	pageIndex: number;
	/** Absent when the message is anchored to the whole page. */
	elementId?: string;
	/** Pointer position on the page, in unscaled page pixels. */
	point?: { x: number; y: number };
}

interface CollectionSlice {
	focusedCollectionName: string | null;
	dataDockMode: "split" | "expanded";
	setDataDockMode: (mode: "split" | "expanded") => void;
	/** Server-owned page↔collection cursors, mirrored wholesale from `state`
	 * pushes and `collection_cursors` signals. Keyed by collectionCursorKey. */
	collectionCursors: Record<string, PageCollectionCursor>;
	/**
	 * Local preview cursor for rows that only exist in a draft — the server
	 * cannot point at them yet. The canvas renders them client-side (same
	 * accepted divergence as edited draft values); on save the override is
	 * promoted to the shared server cursor. Keyed by collectionCursorKey.
	 */
	draftCursorOverrides: Record<string, DraftCursorOverride>;
	setDraftCursorOverride: (
		docName: string,
		pageIndex: number,
		memberId: string | null,
	) => void;
	collections: Collection[];
	collectionDrafts: Record<string, Collection>;
	setCollections: (collections: Collection[]) => void;
	setCollectionCursors: (cursors: PageCollectionCursor[]) => void;
	setFocusedCollection: (name: string | null) => void;
	setCollectionDraft: (collection: Collection) => void;
	clearCollectionDraft: (name: string) => void;
	setCursorMode: (
		docName: string,
		pageIndex: number,
		mode: CollectionCursorMode,
	) => void;
	setCursorMember: (
		docName: string,
		pageIndex: number,
		memberId: string | null,
	) => void;
	moveCursorMember: (docName: string, pageIndex: number, delta: number) => void;
}

interface AssetSlice {
	assets: AssetsListItem[];
	assetsLoaded: boolean;
	assetsLoading: boolean;
	loadAssets: (force?: boolean) => Promise<void>;
	applyAssetCategoryUpdates: (updates: AssetCategoryUpdate[]) => void;
}

interface DocumentStateSlice {
	documentStates: Record<string, DocumentStateClientView>;
	stateCanvasModes: Record<string, StateCanvasMode>;
	stateDockOpen: boolean;
	statePatchPending: Record<string, string>;
	statePatchRequests: Record<string, string>;
	statePatchErrors: Record<string, string>;
	setDocumentState: (
		docName: string,
		view: DocumentStateClientView | null,
	) => void;
	applyStatePages: (
		docName: string,
		pages: StatePageProjection[],
		view: DocumentStateClientView | undefined,
		docList: DocSummary[],
		pageCount?: number,
	) => void;
	setStateCanvasMode: (docName: string, mode: StateCanvasMode) => void;
	setStateDockOpen: (open: boolean) => void;
	beginStatePatch: (
		docName: string,
		pointer: string,
		requestId: string,
	) => void;
	timeoutStatePatch: (requestId: string, error: string) => void;
	settleStatePatch: (requestId: string, error?: string) => void;
	clearStatePatches: () => void;
}

interface DocumentIdentitySlice {
	/** Server-authored pin change: set or clear one document list entry's pin. */
	applyDocumentPin: (name: string, pinnedAt: string | null) => void;
	replaceRenamedDoc: (
		oldName: string,
		doc: Document,
		docList: DocSummary[],
		charteCss: string,
		documentState?: DocumentStateClientView | null,
	) => void;
}

interface StructuredWorkspaceSlice {
	structuredWorkspaces: StructuredWorkspaceView[];
	/** The window of each collection the server holds, by structuredWindowKey. */
	structuredWindows: Record<string, StructuredCollectionWindow>;
	/** Replace the window of its collection. */
	applyStructuredWindow: (window: StructuredCollectionWindow) => void;
	activeStructuredWorkspaceId: string | null;
	activeStructuredCollectionId: string | null;
	structuredWorkspaceLayout: "single" | "split";
	setStructuredWorkspaceLayout: (layout: "single" | "split") => void;
	setStructuredWorkspaces: (workspaces: StructuredWorkspaceView[]) => void;
	setActiveStructuredCollection: (
		workspaceId: string | null,
		collectionId: string | null,
	) => void;
}

interface ShellSlice {
	composerDocName: string | null;
	setComposerDocName: (name: string | null) => void;
	libraryView:
		| "chartes"
		| "photos"
		| "docs"
		| "collections"
		| "structured-workspaces"
		| "exchange";
	libraryOpen: boolean;
	libraryPinned: boolean;
	settingsOpen: boolean;
	documentCategoryFilterRequest: { path: string } | null;
	structuredWorkspaceFilterRequest: { workspaceId: string | null } | null;
	workspaceView: WorkspaceView;
	/** Transient connected-reader presentation; never persisted in documents. */
	mobileReading: boolean;
	themeMode: ThemeMode;
	darkMode: boolean;
	accentColor: string;
	setLibraryView: (view: ShellSlice["libraryView"]) => void;
	filterDocumentsByCategory: (path: string) => void;
	clearDocumentCategoryFilterRequest: () => void;
	filterStructuredWorkspaces: (workspaceId: string | null) => void;
	clearStructuredWorkspaceFilterRequest: () => void;
	toggleLibrary: () => void;
	toggleLibraryPinned: () => void;
	closeLastPanel: () => void;
	toggleSettings: () => void;
	closeSettings: () => void;
	setWorkspaceView: (view: WorkspaceView) => void;
	setThemeMode: (mode: ThemeMode) => void;
	setDarkMode: (value: boolean) => void;
	toggleDarkMode: () => void;
	setAccentColor: (value: string) => void;
}

interface MessageSlice {
	/** Pending messages from the user to the agent. */
	pending: PendingMessage[];
	/** The open message field's anchor; null when no field is open. */
	messageAnchor: MessageAnchor | null;
	addPending: (msg: PendingMessage) => Promise<AnnotationCreateOutcome>;
	editPending: (id: string, text: string) => Promise<AnnotationCreateOutcome>;
	removePending: (id: string) => boolean;
	openMessageField: (anchor: MessageAnchor) => void;
	closeMessageField: () => void;
}

interface AppState
	extends AssetSlice,
		CollectionSlice,
		DocumentStateSlice,
		DocumentIdentitySlice,
		MessageSlice,
		StructuredWorkspaceSlice,
		ShellSlice {
	// Connection
	connected: boolean;
	workspaceHydrated: boolean;
	settingsHydrated: boolean;

	// Multi-doc workspace
	docs: Map<string, Document>;
	workspaceDocNames: string[];
	focusedDocName: string | null;
	focusedPageIndex: number;
	/** Where the client last read: survives reconnections and relaunches. */
	readingPosition: ReadingPosition | null;

	// Global
	docList: DocSummary[];
	chartesCss: Map<string, string>;
	chartesVersion: number;

	// UI
	/** Viewer mode: hides edit affordances and disables workspace persistence */
	readOnly: boolean;
	/** The identifier of a reading link the server answered no document
	 * bears. */
	missingLinkedDocumentId: string | null;
	selectedIds: string[];
	editingElementId: string | null;
	/** Transient annotation tool; never part of the document or saved workspace. */
	annotationDocName: string | null;
	locked: boolean;
	zoom: number;
	autoFocusFit: boolean;
	documentLabelPosition: DocumentLabelPosition;

	// Actions
	setConnected: (v: boolean) => void;
	setReadingOffset: (
		docName: string,
		pageIndex: number,
		offset: number,
	) => void;
	setWorkspaceHydrated: (v: boolean) => void;
	upsertDoc: (
		doc: Document,
		docList: DocSummary[],
		charteCss?: string,
		addToWorkspace?: boolean,
		focus?: boolean,
		explicitFocus?: boolean,
	) => void;
	addDocToWorkspace: (docName: string) => void;
	closeWorkspaceDocuments: (
		docNames: string[],
		options?: { returnToCollection?: boolean },
	) => void;
	openWorkspaceDocument: (
		docName: string,
		structuredWorkspace?: StructuredWorkspaceRenderTarget,
	) => void;
	setFocusedDoc: (docName: string | null) => void;
	setFocusedPage: (
		docName: string,
		pageIndex: number,
		options?: { focus: boolean },
	) => void;
	selectElement: (id: string | null, toggle?: boolean) => void;
	setEditingElement: (id: string | null) => void;
	setLocked: (v: boolean) => void;
	setZoom: (v: number) => void;
	setAutoFocusFit: (autoFocusFit: boolean) => void;
	setDocumentLabelPosition: (position: DocumentLabelPosition) => void;
	applySettings: (settings: Settings) => void;

	// Deprecated — backward compat
	setServerState: (
		doc: Document | null,
		docList: DocSummary[],
		charteCss?: string,
	) => void;
}

function syncWorkspace() {
	setTimeout(() => {
		wsSend({
			type: "workspace_update",
			displayed: useStore.getState().workspaceDocNames,
		});
	}, 0);
}

function loadWorkspace(): string[] {
	try {
		return JSON.parse(localStorage.getItem("maket-workspace") || "null") ?? [];
	} catch {
		return [];
	}
}

// Invariant: workspace STATE (doc list, focused doc) is never persisted in
// readOnly/viewer mode — gate every such helper below. UI PREFS (dark mode,
// bar position, auto-focus-fit) deliberately persist everywhere.
function saveWorkspace(names: string[]) {
	if (useStore.getState().readOnly) return;
	localStorage.setItem("maket-workspace", JSON.stringify(names));
}

function saveFocusedDoc(name: string) {
	if (useStore.getState().readOnly) return;
	localStorage.setItem("maket-focused-doc", name);
}

/** Document, page and the distance from that page's top to the top of the
 * reader, as a fraction of the page height (negative below the top). */
export interface ReadingPosition {
	docName: string;
	pageIndex: number;
	offset: number;
}

const READING_POSITION_KEY = "maket-reading-position";

function loadReadingPosition(): ReadingPosition | null {
	try {
		const value = JSON.parse(
			localStorage.getItem(READING_POSITION_KEY) || "null",
		) as Partial<ReadingPosition> | null;
		if (
			typeof value?.docName !== "string" ||
			!Number.isInteger(value.pageIndex) ||
			typeof value.offset !== "number"
		)
			return null;
		return {
			docName: value.docName,
			pageIndex: Math.max(0, value.pageIndex as number),
			offset: Math.min(1, Math.max(-1, value.offset)),
		};
	} catch {
		return null;
	}
}

function saveReadingPosition(position: ReadingPosition) {
	if (useStore.getState().readOnly) return;
	localStorage.setItem(READING_POSITION_KEY, JSON.stringify(position));
}

function reconcileCollectionDrafts(
	current: Record<string, Collection>,
	collections: readonly Collection[],
): Record<string, Collection> {
	const savedNames = new Set(collections.map((collection) => collection.name));
	return Object.fromEntries(
		Object.entries(current).filter(([name, draft]) => {
			const saved = collections.find((collection) => collection.name === name);
			return savedNames.has(name) && collectionHasChanged(saved, draft);
		}),
	);
}

/**
 * Re-align draft cursor overrides with a fresh server collection push:
 * a row that is now saved graduates to the shared cursor (`promoted`), a
 * row still draft-only stays local, anything else (discarded draft,
 * deleted row) is dropped.
 */
function reconcileDraftCursorOverrides(
	overrides: Record<string, DraftCursorOverride>,
	collections: readonly Collection[],
	drafts: Record<string, Collection>,
): {
	kept: Record<string, DraftCursorOverride>;
	promoted: DraftCursorOverride[];
} {
	const kept: Record<string, DraftCursorOverride> = {};
	const promoted: DraftCursorOverride[] = [];
	const state = useStore.getState();
	for (const [key, override] of Object.entries(overrides)) {
		const collectionName = state.docs.get(override.docName)?.pages[
			override.pageIndex
		]?.collection?.name;
		if (!collectionName) continue;
		const saved = collections.find((item) => item.name === collectionName);
		if (saved?.members.some((member) => member.id === override.memberId)) {
			promoted.push(override);
			continue;
		}
		const draft = drafts[collectionName];
		if (draft?.members.some((member) => member.id === override.memberId)) {
			kept[key] = override;
		}
	}
	return { kept, promoted };
}

export { sortedCollectionMembers } from "./collectionDraft";

/**
 * Effective cursor of a bound page: the server mirror when present, else the
 * same default the server would lazily create (single-row render, first row).
 * An empty collection remains in template mode because there is no row to
 * render yet.
 * Returns null when the page has no collection binding.
 */
export function cursorForPage(
	state: Pick<
		AppState,
		"docs" | "collections" | "collectionDrafts" | "collectionCursors"
	>,
	docName: string,
	pageIndex: number,
): PageCollectionCursor | null {
	const collectionName =
		state.docs.get(docName)?.pages[pageIndex]?.collection?.name;
	if (!collectionName) return null;
	const mirrored =
		state.collectionCursors[collectionCursorKey(docName, pageIndex)];
	if (mirrored && mirrored.collection === collectionName) return mirrored;
	const collection =
		state.collectionDrafts[collectionName] ??
		state.collections.find((item) => item.name === collectionName);
	return {
		docName,
		pageIndex,
		collection: collectionName,
		mode: collection?.members.length ? "rendered" : "template",
		memberId: sortedCollectionMembers(collection)[0]?.id ?? null,
	};
}

/**
 * What the canvas should display for a page: the shared server cursor,
 * except when a draft-only row is being previewed locally — then the
 * override's member (rendered client-side from the draft) takes over.
 */
export function previewCursorForPage(
	state: Pick<
		AppState,
		| "docs"
		| "collections"
		| "collectionDrafts"
		| "collectionCursors"
		| "draftCursorOverrides"
	>,
	docName: string,
	pageIndex: number,
): PageCollectionCursor | null {
	const cursor = cursorForPage(state, docName, pageIndex);
	if (!cursor) return null;
	const override =
		state.draftCursorOverrides[collectionCursorKey(docName, pageIndex)];
	if (!override) return cursor;
	const draft = state.collectionDrafts[cursor.collection];
	const exists = draft?.members.some(
		(member) => member.id === override.memberId,
	);
	return exists ? { ...cursor, memberId: override.memberId } : cursor;
}

function clampPageIndex(doc: Document | undefined, pageIndex: number): number {
	if (!doc || doc.pages.length === 0) return 0;
	return Math.min(doc.pages.length - 1, Math.max(0, Math.trunc(pageIndex)));
}

function preservePageIndex(
	previousDoc: Document | undefined,
	nextDoc: Document | undefined,
	previousIndex: number,
): number {
	const previousPageId =
		previousDoc?.pages[clampPageIndex(previousDoc, previousIndex)]?.id;
	const nextIndex = previousPageId
		? nextDoc?.pages.findIndex((page) => page.id === previousPageId)
		: -1;
	return nextIndex !== undefined && nextIndex >= 0
		? nextIndex
		: clampPageIndex(nextDoc, nextDoc?.activePage ?? 0);
}

function resolveWorkspaceFocus(
	workspaceDocNames: readonly string[],
	requestedDocName: string | null,
	currentDocName: string | null,
	loadedDocs?: ReadonlyMap<string, unknown>,
): string | null {
	if (requestedDocName && workspaceDocNames.includes(requestedDocName)) {
		return requestedDocName;
	}
	if (currentDocName && workspaceDocNames.includes(currentDocName)) {
		return currentDocName;
	}
	if (loadedDocs) {
		for (let index = workspaceDocNames.length - 1; index >= 0; index -= 1) {
			const name = workspaceDocNames[index];
			if (name && loadedDocs.has(name)) return name;
		}
	}
	return workspaceDocNames[workspaceDocNames.length - 1] ?? null;
}

function collectionDockForFocus(
	state: Pick<AppState, "docs" | "dataDockMode" | "focusedCollectionName">,
	docName: string | null,
	pageIndex: number,
): Pick<AppState, "dataDockMode" | "focusedCollectionName"> {
	const collectionName = docName
		? state.docs.get(docName)?.pages[pageIndex]?.collection?.name
		: null;
	if (!collectionName) {
		return { dataDockMode: "split", focusedCollectionName: null };
	}
	if (state.focusedCollectionName === null) {
		return { dataDockMode: "split", focusedCollectionName: null };
	}
	return {
		dataDockMode: "split",
		focusedCollectionName: collectionName,
	};
}

function stateDockForFocus(
	state: Pick<AppState, "docs" | "stateDockOpen">,
	docName: string | null,
): Pick<AppState, "stateDockOpen"> {
	const document = docName ? state.docs.get(docName) : null;
	const template = document?.meta?.structuredWorkspace?.role === "template";
	return {
		stateDockOpen:
			state.stateDockOpen && (document?.dataModel === "state" || template),
	};
}

const _savedWorkspace = loadWorkspace();
const _savedFocused = localStorage.getItem("maket-focused-doc") || null;
const _initialFocus = resolveWorkspaceFocus(
	_savedWorkspace,
	_savedFocused,
	null,
);
const _savedReading = loadReadingPosition();
const _initialReading =
	_savedReading && _savedReading.docName === _initialFocus
		? _savedReading
		: null;
let assetLoadPromise: Promise<void> | null = null;
let assetReloadQueued = false;
let assetCategoryRevision = 0;
const assetCategoryDeltas = new Map<
	string,
	{ revision: number; category: string }
>();

function withAssetCategoryUpdates(
	assets: AssetsListItem[],
	updates: AssetCategoryUpdate[],
): AssetsListItem[] {
	const categories = new Map(
		updates.map((update) => [update.filename, update.category]),
	);
	return assets.map((asset) => {
		const category = categories.get(asset.file);
		return category === undefined ? asset : { ...asset, category };
	});
}

export const useStore = create<AppState>((set, get) => ({
	connected: false,
	workspaceHydrated: false,
	settingsHydrated: false,
	docs: new Map(),
	workspaceDocNames: _savedWorkspace,
	focusedDocName: _initialFocus,
	focusedPageIndex: _initialReading?.pageIndex ?? 0,
	readingPosition: _initialReading,
	focusedCollectionName: null,
	dataDockMode: "split",
	collectionCursors: {},
	draftCursorOverrides: {},
	collectionDrafts: {},
	assets: [],
	assetsLoaded: false,
	assetsLoading: false,
	docList: [],
	documentStates: {},
	stateCanvasModes: {},
	stateDockOpen: false,
	statePatchPending: {},
	statePatchRequests: {},
	statePatchErrors: {},
	chartesCss: new Map(),
	chartesVersion: 0,
	collections: [],
	structuredWorkspaces: [],
	structuredWindows: {},
	applyStructuredWindow: (held) =>
		set((state) => ({
			structuredWindows: {
				...state.structuredWindows,
				[structuredWindowKey(held.workspaceId, held.collectionId)]: held,
			},
		})),
	structuredWorkspaceLayout:
		localStorage.getItem("maket-structured-layout") === "single"
			? "single"
			: "split",
	setStructuredWorkspaceLayout: (layout) => {
		localStorage.setItem("maket-structured-layout", layout);
		const state = get();
		const workspace = state.structuredWorkspaces.find(
			(candidate) => candidate.id === state.activeStructuredWorkspaceId,
		);
		const item = workspace
			? knownStructuredItems(state, workspace.id).find((candidate) =>
					state.workspaceDocNames.includes(candidate.documentName),
				)
			: undefined;
		const index = workspace?.collectionDocuments.find(
			(candidate) => candidate.collectionId === item?.collectionId,
		);
		set({ structuredWorkspaceLayout: layout });
		if (!workspace || !item || !index) return;
		const workspaceDocNames =
			layout === "split"
				? [index.documentName, item.documentName]
				: [item.documentName];
		set({ workspaceDocNames });
		saveWorkspace(workspaceDocNames);
		syncWorkspace();
		if (layout === "single") state.setFocusedDoc(item.documentName);
		if (!state.docs.has(index.documentName))
			sendBackgroundLoadDoc(index.documentName, {
				workspaceId: workspace.id,
				collectionId: index.collectionId,
			});
	},
	activeStructuredWorkspaceId: null,
	activeStructuredCollectionId: null,
	readOnly: false,
	missingLinkedDocumentId: null,
	selectedIds: [],
	editingElementId: null,
	messageAnchor: null,
	annotationDocName: null,
	pending: [],
	libraryView:
		(localStorage.getItem("maket-library-view") as
			| "chartes"
			| "photos"
			| "docs"
			| "collections"
			| "structured-workspaces"
			| "exchange") || "docs",
	libraryOpen: localStorage.getItem("maket-library-open") !== "false",
	libraryPinned: localStorage.getItem("maket-library-pinned") === "true",
	composerDocName: null,
	setComposerDocName: (composerDocName) =>
		set(() => ({
			composerDocName,
			...(composerDocName
				? { annotationDocName: null, messageAnchor: null }
				: {}),
		})),
	settingsOpen: false,
	documentCategoryFilterRequest: null,
	structuredWorkspaceFilterRequest: null,
	mobileReading: false,
	workspaceView:
		localStorage.getItem("maket-workspace-view") === "reading"
			? "reading"
			: "canvas",
	themeMode: DEFAULT_SETTINGS.themeMode,
	darkMode: resolveDarkMode(DEFAULT_SETTINGS.themeMode),
	accentColor: DEFAULT_SETTINGS.accentColor,
	locked: false,
	zoom: 100,
	autoFocusFit: DEFAULT_SETTINGS.autoFocusFit,
	documentLabelPosition: DEFAULT_SETTINGS.documentLabelPosition,

	setConnected: (connected) =>
		set(
			connected
				? { connected }
				: { connected, workspaceHydrated: false, settingsHydrated: false },
		),
	setWorkspaceHydrated: (workspaceHydrated) => set({ workspaceHydrated }),
	setReadingOffset: (docName, pageIndex, offset) =>
		set((s) => {
			if (s.focusedDocName !== docName || s.focusedPageIndex !== pageIndex)
				return {};
			const position = {
				docName,
				pageIndex,
				offset: Math.min(1, Math.max(-1, offset)),
			};
			const current = s.readingPosition;
			if (
				current?.docName === position.docName &&
				current.pageIndex === position.pageIndex &&
				Math.abs(current.offset - position.offset) < 0.001
			)
				return {};
			saveReadingPosition(position);
			return { readingPosition: position };
		}),
	setStructuredWorkspaces: (structuredWorkspaces) => {
		const previous = get();
		const items = knownStructuredItems(previous);
		const itemsOf = (workspaceId: string) =>
			items.filter((item) => item.workspaceId === workspaceId);
		const previouslyOwned = new Set([
			...previous.structuredWorkspaces.flatMap((workspace) => [
				...workspace.templateDocuments.map((document) => document.documentName),
				...workspace.collectionDocuments.map(
					(document) => document.documentName,
				),
			]),
			...items.map((item) => item.documentName),
		]);
		const restored = previous.activeStructuredWorkspaceId
			? undefined
			: structuredWorkspaces.find((workspace) =>
					[
						...workspace.collectionDocuments,
						...itemsOf(workspace.id),
						...workspace.templateDocuments,
					].some(
						(document) => document.documentName === previous.focusedDocName,
					),
				);
		const active =
			restored ??
			structuredWorkspaces.find(
				(workspace) => workspace.id === previous.activeStructuredWorkspaceId,
			);
		const restoredCollection =
			restored &&
			[...restored.collectionDocuments, ...itemsOf(restored.id)].find(
				(document) => document.documentName === previous.focusedDocName,
			)?.collectionId;
		const allowed = new Set(
			active
				? [
						...active.templateDocuments.map(
							(document) => document.documentName,
						),
						...(active.integrity.status === "ready"
							? [
									...active.collectionDocuments.map(
										(document) => document.documentName,
									),
									...itemsOf(active.id).map((item) => item.documentName),
								]
							: []),
					]
				: [],
		);
		set({
			structuredWorkspaces,
			...(active
				? {
						activeStructuredWorkspaceId: active.id,
						activeStructuredCollectionId: restored
							? (restoredCollection ?? null)
							: previous.activeStructuredCollectionId,
					}
				: {
						activeStructuredWorkspaceId: null,
						activeStructuredCollectionId: null,
					}),
		});
		const incompatible = previous.workspaceDocNames.filter(
			(name) => previouslyOwned.has(name) && !allowed.has(name),
		);
		if (incompatible.length > 0)
			get().closeWorkspaceDocuments(incompatible, {
				returnToCollection: false,
			});
	},
	setActiveStructuredCollection: (
		activeStructuredWorkspaceId,
		activeStructuredCollectionId,
	) => set({ activeStructuredWorkspaceId, activeStructuredCollectionId }),
	loadAssets: async (force = false) => {
		const current = get();
		if (assetLoadPromise) {
			if (force) assetReloadQueued = true;
			await assetLoadPromise;
			return;
		}
		if (!force && current.assetsLoaded) return;
		set({ assetsLoading: true });
		const requestRevision = assetCategoryRevision;
		assetLoadPromise = (async () => {
			try {
				const response = await fetch(browserPath("/api/assets"), {
					signal: AbortSignal.timeout(15_000),
				});
				const data = (await response.json()) as AssetsListResponse;
				const responseRevision = assetCategoryRevision;
				const interveningUpdates = Array.from(
					assetCategoryDeltas,
					([filename, delta]) => ({
						filename,
						...delta,
					}),
				).filter((delta) => delta.revision > requestRevision);
				set({
					assets: withAssetCategoryUpdates(
						data.images ?? [],
						interveningUpdates,
					),
					assetsLoaded: true,
					assetsLoading: false,
				});
				for (const [filename, delta] of assetCategoryDeltas) {
					if (delta.revision <= responseRevision)
						assetCategoryDeltas.delete(filename);
				}
			} catch {
				set({ assetsLoading: false });
			} finally {
				assetLoadPromise = null;
				if (assetReloadQueued) {
					assetReloadQueued = false;
					await get().loadAssets(true);
				}
			}
		})();
		await assetLoadPromise;
	},
	applyAssetCategoryUpdates: (updates) => {
		assetCategoryRevision += 1;
		for (const update of updates) {
			assetCategoryDeltas.set(update.filename, {
				revision: assetCategoryRevision,
				category: update.category,
			});
		}
		set((state) => ({
			assets: withAssetCategoryUpdates(state.assets, updates),
		}));
	},
	setDocumentState: (docName, view) =>
		set((s) => {
			if (view) {
				return {
					documentStates: { ...s.documentStates, [docName]: view },
					stateCanvasModes: {
						...s.stateCanvasModes,
						[docName]: s.stateCanvasModes[docName] ?? "live",
					},
				};
			}
			const { [docName]: _state, ...documentStates } = s.documentStates;
			const { [docName]: _mode, ...stateCanvasModes } = s.stateCanvasModes;
			const prefix = `${docName}\u0000`;
			const statePatchPending = Object.fromEntries(
				Object.entries(s.statePatchPending).filter(
					([key]) => !key.startsWith(prefix),
				),
			);
			const statePatchErrors = Object.fromEntries(
				Object.entries(s.statePatchErrors).filter(
					([key]) => !key.startsWith(prefix),
				),
			);
			const statePatchRequests = Object.fromEntries(
				Object.entries(s.statePatchRequests).filter(
					([, key]) => !key.startsWith(prefix),
				),
			);
			return {
				documentStates,
				stateCanvasModes,
				stateDockOpen: s.focusedDocName === docName ? false : s.stateDockOpen,
				statePatchPending,
				statePatchRequests,
				statePatchErrors,
			};
		}),
	applyStatePages: (docName, pages, change, docList, pageCount) =>
		set((s) => {
			const view = nextDocumentStateView(s.documentStates[docName], change);
			const documentStates = view
				? { ...s.documentStates, [docName]: view }
				: s.documentStates;
			const current = s.docs.get(docName);
			if (!current) return { documentStates, docList };
			const nextPages = projectStatePages(current.pages, pages, pageCount);
			const docs = new Map(s.docs);
			docs.set(docName, {
				...current,
				pages: nextPages,
				activePage: Math.min(
					current.activePage,
					Math.max(0, nextPages.length - 1),
				),
			});
			return {
				docs,
				docList,
				documentStates,
			};
		}),
	setStateCanvasMode: (docName, mode) =>
		set((s) => ({
			stateCanvasModes: { ...s.stateCanvasModes, [docName]: mode },
			selectedIds: [],
			editingElementId: null,
		})),
	setStateDockOpen: (stateDockOpen) =>
		set({
			stateDockOpen,
			focusedCollectionName: stateDockOpen ? null : get().focusedCollectionName,
			dataDockMode: stateDockOpen ? "split" : get().dataDockMode,
			selectedIds: [],
			editingElementId: null,
		}),
	beginStatePatch: (docName, pointer, requestId) =>
		set((s) => {
			const key = statePatchKey(docName, pointer);
			const { [key]: _previousError, ...statePatchErrors } = s.statePatchErrors;
			return {
				statePatchPending: { ...s.statePatchPending, [key]: requestId },
				statePatchRequests: { ...s.statePatchRequests, [requestId]: key },
				statePatchErrors,
			};
		}),
	timeoutStatePatch: (requestId, error) =>
		set((s) => {
			const key = s.statePatchRequests[requestId];
			if (!key || s.statePatchPending[key] !== requestId) return {};
			const { [key]: _pending, ...statePatchPending } = s.statePatchPending;
			return {
				statePatchPending,
				statePatchErrors: { ...s.statePatchErrors, [key]: error },
			};
		}),
	settleStatePatch: (requestId, error) =>
		set((s) => {
			const key = s.statePatchRequests[requestId];
			if (!key) return {};
			const { [requestId]: _request, ...statePatchRequests } =
				s.statePatchRequests;
			const newerRequest = s.statePatchPending[key];
			if (newerRequest && newerRequest !== requestId) {
				return { statePatchRequests };
			}
			const { [key]: _pending, ...statePatchPending } = s.statePatchPending;
			if (error) {
				return {
					statePatchPending,
					statePatchRequests,
					statePatchErrors: { ...s.statePatchErrors, [key]: error },
				};
			}
			const { [key]: _previousError, ...statePatchErrors } = s.statePatchErrors;
			return { statePatchPending, statePatchRequests, statePatchErrors };
		}),
	clearStatePatches: () =>
		set({
			statePatchPending: {},
			statePatchRequests: {},
			statePatchErrors: {},
		}),
	setCollections: (collections) => {
		const s = get();
		const collectionDrafts = reconcileCollectionDrafts(
			s.collectionDrafts,
			collections,
		);
		const { kept, promoted } = reconcileDraftCursorOverrides(
			s.draftCursorOverrides,
			collections,
			collectionDrafts,
		);
		set({ collections, collectionDrafts, draftCursorOverrides: kept });
		// A previewed draft row that just got saved becomes the shared cursor.
		for (const override of promoted) {
			wsSend({
				type: "collection_cursor_set",
				docName: override.docName,
				pageIndex: override.pageIndex,
				memberId: override.memberId,
			});
		}
	},
	setDraftCursorOverride: (docName, pageIndex, memberId) =>
		set((s) => {
			const key = collectionCursorKey(docName, pageIndex);
			if (memberId === null) {
				const { [key]: _removed, ...draftCursorOverrides } =
					s.draftCursorOverrides;
				return { draftCursorOverrides };
			}
			return {
				draftCursorOverrides: {
					...s.draftCursorOverrides,
					[key]: { docName, pageIndex, memberId },
				},
			};
		}),
	setCollectionCursors: (cursors) =>
		set({
			collectionCursors: Object.fromEntries(
				cursors.map((cursor) => [
					collectionCursorKey(cursor.docName, cursor.pageIndex),
					cursor,
				]),
			),
		}),
	setFocusedCollection: (focusedCollectionName) =>
		set({
			focusedCollectionName,
			stateDockOpen: focusedCollectionName ? false : get().stateDockOpen,
			selectedIds: [],
		}),
	setDataDockMode: (dataDockMode) => set({ dataDockMode }),
	setCollectionDraft: (collection) =>
		set((s) => ({
			collectionDrafts: {
				...s.collectionDrafts,
				[collection.name]: collection,
			},
		})),
	clearCollectionDraft: (name) => {
		const s = get();
		const { [name]: _removed, ...collectionDrafts } = s.collectionDrafts;
		// Discarding a draft also discards local previews of its unsaved rows.
		const { kept } = reconcileDraftCursorOverrides(
			s.draftCursorOverrides,
			s.collections,
			collectionDrafts,
		);
		set({ collectionDrafts, draftCursorOverrides: kept });
	},
	// Editor cursor mutations go through the server. The read-only standalone
	// viewer has no WebSocket, so its preview-only cursor is updated locally.
	setCursorMode: (docName, pageIndex, mode) => {
		const s = get();
		if (!s.readOnly) {
			wsSend({ type: "collection_cursor_set", docName, pageIndex, mode });
			return;
		}
		const cursor = cursorForPage(s, docName, pageIndex);
		if (!cursor) return;
		set({
			collectionCursors: {
				...s.collectionCursors,
				[collectionCursorKey(docName, pageIndex)]: { ...cursor, mode },
			},
		});
	},
	setCursorMember: (docName, pageIndex, memberId) => {
		const s = get();
		if (!s.readOnly) {
			wsSend({ type: "collection_cursor_set", docName, pageIndex, memberId });
			return;
		}
		const cursor = cursorForPage(s, docName, pageIndex);
		if (!cursor) return;
		set({
			collectionCursors: {
				...s.collectionCursors,
				[collectionCursorKey(docName, pageIndex)]: { ...cursor, memberId },
			},
		});
	},
	moveCursorMember: (docName, pageIndex, delta) => {
		const s = get();
		const cursor = cursorForPage(s, docName, pageIndex);
		if (!cursor) return;
		const members = sortedCollectionMembers(
			s.collections.find((item) => item.name === cursor.collection),
		);
		if (members.length === 0) return;
		const currentIndex = Math.max(
			0,
			members.findIndex((member) => member.id === cursor.memberId),
		);
		const nextIndex = Math.min(
			members.length - 1,
			Math.max(0, currentIndex + delta),
		);
		const memberId = members[nextIndex]?.id ?? null;
		if (memberId === cursor.memberId) return;
		if (s.readOnly) {
			set({
				collectionCursors: {
					...s.collectionCursors,
					[collectionCursorKey(docName, pageIndex)]: {
						...cursor,
						memberId,
					},
				},
			});
			return;
		}
		wsSend({ type: "collection_cursor_set", docName, pageIndex, memberId });
	},

	upsertDoc: (
		doc,
		docList,
		charteCss,
		addToWorkspace = true,
		focus = false,
		explicitFocus = false,
	) =>
		set((s) => {
			const previousFocusedDoc = s.docs.get(s.focusedDocName ?? "");
			const docs = new Map(s.docs);
			docs.set(doc.name, doc);
			const inWorkspace = s.workspaceDocNames.includes(doc.name);
			let workspaceDocNames = s.workspaceDocNames;
			if (!inWorkspace && addToWorkspace) {
				// Insert near same-category docs, or before focused doc
				const newCat = docList.find((d) => d.name === doc.name)?.category;
				const sameCatIdxs = s.workspaceDocNames
					.map((n, i) => ({ n, i }))
					.filter(
						({ n }) => docList.find((d) => d.name === n)?.category === newCat,
					)
					.map(({ i }) => i);
				const insertAfter =
					sameCatIdxs.length > 0
						? Math.max(...sameCatIdxs)
						: s.focusedDocName
							? s.workspaceDocNames.indexOf(s.focusedDocName) - 1
							: s.workspaceDocNames.length - 1;
				const pos = insertAfter + 1;
				workspaceDocNames = [
					...s.workspaceDocNames.slice(0, pos),
					doc.name,
					...s.workspaceDocNames.slice(pos),
				];
			}
			const ownership = doc.meta?.structuredWorkspace;
			const navigating =
				explicitFocus &&
				addToWorkspace &&
				ownership &&
				ownership.role !== "template";
			if (navigating && !s.mobileReading) {
				const workspace = s.structuredWorkspaces.find(
					(candidate) => candidate.id === ownership.workspaceId,
				);
				const index = workspace?.collectionDocuments.find(
					(candidate) => candidate.collectionId === ownership.collectionId,
				);
				// Keep the index cached, with its current page, while replacing the visible child.
				if (index && s.focusedDocName === index.documentName) {
					const parent = docs.get(index.documentName);
					if (parent)
						docs.set(parent.name, {
							...parent,
							activePage: s.focusedPageIndex,
						});
				}
				workspaceDocNames =
					ownership.role === "item" &&
					index &&
					s.structuredWorkspaceLayout === "split"
						? [index.documentName, doc.name]
						: [doc.name];
			} else if (
				!s.mobileReading &&
				ownership?.role === "collection" &&
				(inWorkspace || addToWorkspace)
			) {
				const workspace = s.structuredWorkspaces.find(
					(candidate) => candidate.id === ownership.workspaceId,
				);
				const child = workspace
					? knownStructuredItems(s, workspace.id).find(
							(item) =>
								item.collectionId === ownership.collectionId &&
								s.workspaceDocNames.includes(item.documentName),
						)
					: undefined;
				if (child)
					workspaceDocNames =
						s.structuredWorkspaceLayout === "split"
							? [doc.name, child.documentName]
							: [child.documentName];
			}
			// Reading is deliberately user-steady: server work may update or open
			// documents in the background, but must not replace the document being
			// read. Manual UI focus still goes through setFocusedDoc/setFocusedPage.
			const acceptServerFocus =
				focus && (s.workspaceView !== "reading" || explicitFocus);
			// Explicit focus normally wins. Otherwise auto-focus only on the first
			// document added when nothing was focused yet.
			let focusedDocName: string | null;
			if (acceptServerFocus) {
				focusedDocName = doc.name;
			} else if (!inWorkspace && addToWorkspace && !s.focusedDocName) {
				focusedDocName = doc.name;
			} else {
				focusedDocName = s.focusedDocName ?? (inWorkspace ? doc.name : null);
			}
			// While the document being read is still on its way, its page stays
			// the one the client remembers, not the server's active page.
			const awaitedFocus =
				!previousFocusedDoc &&
				focusedDocName !== null &&
				focusedDocName === s.focusedDocName &&
				(focusedDocName !== doc.name ||
					s.readingPosition?.docName === doc.name);
			const focusedPageIndex =
				focusedDocName === doc.name &&
				(acceptServerFocus || focusedDocName !== s.focusedDocName)
					? clampPageIndex(doc, doc.activePage)
					: awaitedFocus
						? focusedDocName === doc.name
							? clampPageIndex(doc, s.focusedPageIndex)
							: s.focusedPageIndex
						: preservePageIndex(
								previousFocusedDoc,
								docs.get(focusedDocName ?? ""),
								s.focusedPageIndex,
							);
			const chartesCss = new Map(s.chartesCss);
			if (charteCss !== undefined) chartesCss.set(doc.name, charteCss);
			saveWorkspace(workspaceDocNames);
			syncWorkspace();
			if (focusedDocName) saveFocusedDoc(focusedDocName);
			const focusChanged =
				focusedDocName !== s.focusedDocName ||
				focusedPageIndex !== s.focusedPageIndex;
			const collectionDock = focusChanged
				? collectionDockForFocus(
						{ ...s, docs },
						focusedDocName,
						focusedPageIndex,
					)
				: {
						dataDockMode: s.dataDockMode,
						focusedCollectionName: s.focusedCollectionName,
					};
			const stateDock = focusChanged
				? stateDockForFocus({ ...s, docs }, focusedDocName)
				: { stateDockOpen: s.stateDockOpen };
			return {
				docs,
				workspaceDocNames,
				...(ownership &&
				ownership.role !== "template" &&
				focusedDocName === doc.name
					? {
							activeStructuredWorkspaceId: ownership.workspaceId,
							activeStructuredCollectionId: ownership.collectionId ?? null,
						}
					: {}),
				focusedDocName,
				focusedPageIndex,
				...collectionDock,
				...stateDock,
				docList,
				chartesCss,
			};
		}),

	applyDocumentPin: (name, pinnedAt) =>
		set((s) => {
			const owner = s.docs.get(name)?.meta?.structuredWorkspace;
			const item =
				owner?.role === "item"
					? {
							id: owner.itemId,
							collectionId: owner.collectionId,
							documentName: name,
						}
					: s.structuredWorkspaces
							.flatMap((workspace) => workspace.pinnedItems)
							.find((candidate) => candidate.documentName === name);
			if (!s.docList.some((entry) => entry.name === name) && !item) return {};
			return {
				structuredWorkspaces: s.structuredWorkspaces.map((workspace) => {
					const kept = workspace.pinnedItems.filter(
						(candidate) => candidate.documentName !== name,
					);
					const owns =
						item &&
						(owner?.role === "item"
							? owner.workspaceId === workspace.id
							: kept.length !== workspace.pinnedItems.length);
					if (!owns) return workspace;
					return {
						...workspace,
						pinnedItems:
							pinnedAt && item ? [...kept, { ...item, pinnedAt }] : kept,
					};
				}),
				docList: s.docList.map((entry) => {
					if (entry.name !== name) return entry;
					const { pinnedAt: _previous, ...rest } = entry;
					return pinnedAt ? { ...rest, pinnedAt } : rest;
				}),
			};
		}),

	replaceRenamedDoc: (oldName, doc, docList, charteCss, documentState) =>
		set((s) => {
			const docs = new Map(s.docs);
			docs.delete(oldName);
			docs.set(doc.name, doc);
			const workspaceDocNames = [
				...new Set(
					s.workspaceDocNames.map((name) =>
						name === oldName ? doc.name : name,
					),
				),
			];
			const focusedDocName =
				s.focusedDocName === oldName ? doc.name : s.focusedDocName;
			const focusedPageIndex =
				s.focusedDocName === oldName
					? clampPageIndex(doc, s.focusedPageIndex)
					: s.focusedPageIndex;
			const chartesCss = new Map(s.chartesCss);
			chartesCss.delete(oldName);
			chartesCss.set(doc.name, charteCss);
			const documentStates = { ...s.documentStates };
			delete documentStates[oldName];
			if (documentState) documentStates[doc.name] = documentState;
			const stateCanvasModes = { ...s.stateCanvasModes };
			const oldCanvasMode = stateCanvasModes[oldName];
			delete stateCanvasModes[oldName];
			if (oldCanvasMode) stateCanvasModes[doc.name] = oldCanvasMode;
			saveWorkspace(workspaceDocNames);
			syncWorkspace();
			if (focusedDocName) saveFocusedDoc(focusedDocName);
			return {
				docs,
				workspaceDocNames,
				focusedDocName,
				focusedPageIndex,
				docList,
				chartesCss,
				documentStates,
				stateCanvasModes,
			};
		}),

	addDocToWorkspace: (docName) =>
		set((s) => {
			if (s.workspaceDocNames.includes(docName)) return {};
			const workspaceDocNames = [...s.workspaceDocNames, docName];
			const focusedDocName = resolveWorkspaceFocus(
				workspaceDocNames,
				s.focusedDocName,
				null,
			);
			const focusChanged = focusedDocName !== s.focusedDocName;
			const focusedPageIndex = focusChanged
				? clampPageIndex(
						s.docs.get(focusedDocName ?? ""),
						s.docs.get(focusedDocName ?? "")?.activePage ?? 0,
					)
				: s.focusedPageIndex;
			saveWorkspace(workspaceDocNames);
			if (focusChanged) saveFocusedDoc(focusedDocName ?? "");
			return {
				workspaceDocNames,
				focusedDocName,
				focusedPageIndex,
				selectedIds: focusChanged ? [] : s.selectedIds,
				...(focusChanged
					? collectionDockForFocus(s, focusedDocName, focusedPageIndex)
					: {}),
			};
		}),

	closeWorkspaceDocuments: (docNames, options) => {
		const names = new Set(docNames);
		if (names.size === 0) return;
		const current = get();
		cancelDocumentLoads(
			names,
			current.workspaceDocNames.length > 0 &&
				current.workspaceDocNames.every((name) => names.has(name)),
		);
		const closesWorkspace = current.workspaceDocNames.some((name) =>
			names.has(name),
		);
		const closesLoadedDocument = [...names].some((name) =>
			current.docs.has(name),
		);
		if (!closesWorkspace && !closesLoadedDocument) return;
		const workspace = current.structuredWorkspaces.find(
			(candidate) =>
				candidate.id === current.activeStructuredWorkspaceId &&
				candidate.integrity.status === "ready",
		);
		const workspaceItems = workspace
			? knownStructuredItems(current, workspace.id)
			: [];
		const closingItem = workspaceItems.find(
			(item) =>
				names.has(item.documentName) &&
				current.workspaceDocNames.includes(item.documentName),
		);
		const returnIndex =
			options?.returnToCollection === false
				? undefined
				: workspace?.collectionDocuments.find(
						(index) =>
							index.collectionId === closingItem?.collectionId &&
							!names.has(index.documentName),
					);
		if (closesWorkspace) cancelFitForWorkspaceRemoval();
		set((s) => {
			const workspaceDocNames = returnIndex
				? [returnIndex.documentName]
				: s.workspaceDocNames.filter((name) => !names.has(name));
			saveWorkspace(workspaceDocNames);
			const docs = new Map(s.docs);
			for (const name of names) docs.delete(name);
			const remainingItem = workspaceItems.find((item) =>
				workspaceDocNames.includes(item.documentName),
			);
			const closesIndex = workspace?.collectionDocuments.some(
				(index) =>
					names.has(index.documentName) &&
					index.collectionId === remainingItem?.collectionId,
			);
			if (closesIndex)
				localStorage.setItem("maket-structured-layout", "single");
			const focusedDocName = resolveWorkspaceFocus(
				workspaceDocNames,
				returnIndex?.documentName ??
					(s.focusedDocName && !names.has(s.focusedDocName)
						? s.focusedDocName
						: null),
				null,
				docs,
			);
			const focusChanged = focusedDocName !== s.focusedDocName;
			const focusedPageIndex = clampPageIndex(
				docs.get(focusedDocName ?? ""),
				focusChanged
					? (docs.get(focusedDocName ?? "")?.activePage ?? 0)
					: s.focusedPageIndex,
			);
			return {
				workspaceDocNames,
				...(closesIndex
					? { structuredWorkspaceLayout: "single" as const }
					: {}),
				docs,
				focusedDocName,
				focusedPageIndex,
				selectedIds: focusChanged ? [] : s.selectedIds,
				...collectionDockForFocus(
					{ ...s, docs },
					focusedDocName,
					focusedPageIndex,
				),
			};
		});
		if (closesWorkspace) {
			syncWorkspace();
			const next = get();
			saveFocusedDoc(next.focusedDocName ?? "");
			if (next.focusedDocName) {
				if (!next.docs.has(next.focusedDocName)) {
					if (returnIndex && workspace)
						sendLoadDoc(next.focusedDocName, {
							workspaceId: workspace.id,
							collectionId: returnIndex.collectionId,
						});
					else wsSend({ type: "load_document", name: next.focusedDocName });
				}
				if (next.workspaceView === "canvas") {
					requestFit({
						docName: next.focusedDocName,
						pageIndex: next.focusedPageIndex,
					});
				}
			}
		}
	},

	openWorkspaceDocument: (docName, structuredWorkspace) => {
		beginMobileNavigation({
			focusedDocName: docName,
			libraryOpen: false,
			settingsOpen: false,
		});
		let state = get();
		if (
			state.workspaceView === "reading" &&
			state.workspaceDocNames.includes(docName) &&
			state.docs.has(docName)
		) {
			state.setFocusedDoc(docName);
			return;
		}
		// Reader and document pickers use names; recover the same ownership
		// context as a click in the structured workspace navigation.
		const items = knownStructuredItems(state);
		const itemsOf = (workspaceId: string) =>
			items.filter((item) => item.workspaceId === workspaceId);
		if (!structuredWorkspace) {
			const owner = state.structuredWorkspaces.find((workspace) =>
				[
					...workspace.collectionDocuments,
					...workspace.templateDocuments,
					...itemsOf(workspace.id),
				].some((entry) => entry.documentName === docName),
			);
			const entry =
				owner &&
				[
					...owner.collectionDocuments,
					...owner.templateDocuments,
					...itemsOf(owner.id),
				].find((candidate) => candidate.documentName === docName);
			if (owner && entry)
				structuredWorkspace = {
					workspaceId: owner.id,
					collectionId:
						"collectionId" in entry ? entry.collectionId : undefined,
				};
		}
		const ownedNames = new Set([
			...state.structuredWorkspaces.flatMap((workspace) => [
				...workspace.templateDocuments.map((document) => document.documentName),
				...workspace.collectionDocuments.map(
					(document) => document.documentName,
				),
			]),
			...items.map((item) => item.documentName),
		]);
		const allowed = structuredWorkspace
			? new Set(
					state.structuredWorkspaces
						.filter(
							(workspace) => workspace.id === structuredWorkspace.workspaceId,
						)
						.flatMap((workspace) => [
							...workspace.templateDocuments.map(
								(document) => document.documentName,
							),
							...workspace.collectionDocuments.map(
								(document) => document.documentName,
							),
							...itemsOf(workspace.id).map((item) => item.documentName),
						]),
				)
			: null;
		const incompatible = state.workspaceDocNames.filter((name) =>
			allowed ? !allowed.has(name) : ownedNames.has(name),
		);
		if (!state.mobileReading && incompatible.length > 0) {
			state.closeWorkspaceDocuments(incompatible, {
				returnToCollection: false,
			});
			state = get();
		}
		if (structuredWorkspace) {
			const workspace = state.structuredWorkspaces.find(
				(candidate) => candidate.id === structuredWorkspace.workspaceId,
			);
			const item = workspace
				? itemsOf(workspace.id).find(
						(candidate) => candidate.documentName === docName,
					)
				: undefined;
			const index = workspace?.collectionDocuments.find(
				(candidate) =>
					candidate.collectionId ===
					(item?.collectionId ?? structuredWorkspace.collectionId),
			);
			if (workspace && index && !state.docs.has(index.documentName))
				sendBackgroundLoadDoc(index.documentName, {
					workspaceId: workspace.id,
					collectionId: index.collectionId,
				});
		}
		if (
			structuredWorkspace ||
			!state.workspaceDocNames.includes(docName) ||
			!state.docs.has(docName)
		) {
			sendLoadDoc(docName, structuredWorkspace);
			return;
		}
		state.setFocusedDoc(docName);
		if (state.workspaceView === "canvas") requestFit({ docName });
	},

	setFocusedDoc: (docName) =>
		set((s) => {
			const focusedDocName = resolveWorkspaceFocus(
				s.workspaceDocNames,
				docName,
				s.focusedDocName,
			);
			const focusedPageIndex = clampPageIndex(
				s.docs.get(focusedDocName ?? ""),
				s.docs.get(focusedDocName ?? "")?.activePage ?? 0,
			);
			const collectionDock = collectionDockForFocus(
				s,
				focusedDocName,
				focusedPageIndex,
			);
			const stateDock = stateDockForFocus(s, focusedDocName);
			if (
				s.focusedDocName === focusedDocName &&
				s.focusedPageIndex === focusedPageIndex &&
				s.dataDockMode === collectionDock.dataDockMode &&
				s.focusedCollectionName === collectionDock.focusedCollectionName &&
				s.stateDockOpen === stateDock.stateDockOpen
			)
				return {};
			saveFocusedDoc(focusedDocName ?? "");
			return {
				focusedDocName,
				focusedPageIndex,
				selectedIds: s.focusedDocName === focusedDocName ? s.selectedIds : [],
				...collectionDock,
				...stateDock,
			};
		}),

	setFocusedPage: (docName, pageIndex, options) =>
		set((s) => {
			if (!s.workspaceDocNames.includes(docName)) return {};
			const doc = s.docs.get(docName);
			const focusedPageIndex = clampPageIndex(doc, pageIndex);
			const docs =
				doc && doc.activePage !== focusedPageIndex
					? new Map(s.docs).set(docName, {
							...doc,
							activePage: focusedPageIndex,
						})
					: s.docs;
			// Passive visibility observers remember their own pane without
			// stealing focus from the other side of a split workspace.
			if (options?.focus === false && s.focusedDocName !== docName)
				return docs === s.docs ? {} : { docs };
			if (
				s.focusedDocName === docName &&
				s.focusedPageIndex === focusedPageIndex
			) {
				return docs === s.docs ? {} : { docs };
			}
			saveFocusedDoc(docName);
			return {
				docs,
				focusedDocName: docName,
				focusedPageIndex,
				selectedIds: [],
				...collectionDockForFocus(s, docName, focusedPageIndex),
				...stateDockForFocus(s, docName),
			};
		}),

	selectElement: (id, toggle = false) =>
		set((s) => {
			if (!id) return { selectedIds: [], messageAnchor: null };
			if (toggle) {
				const has = s.selectedIds.includes(id);
				return {
					selectedIds: has
						? s.selectedIds.filter((x) => x !== id)
						: [...s.selectedIds, id],
					messageAnchor: null,
				};
			}
			return { selectedIds: [id], messageAnchor: null };
		}),

	setEditingElement: (id) => set({ editingElementId: id }),

	setLibraryView: (libraryView) => {
		beginMobileNavigation();
		localStorage.setItem("maket-library-view", libraryView);
		localStorage.setItem("maket-library-open", "true");
		set({ libraryView, libraryOpen: true, settingsOpen: false });
	},
	filterDocumentsByCategory: (path) => {
		beginMobileNavigation();
		localStorage.setItem("maket-library-view", "docs");
		localStorage.setItem("maket-library-open", "true");
		set({
			libraryView: "docs",
			libraryOpen: true,
			settingsOpen: false,
			documentCategoryFilterRequest: { path },
		});
	},
	clearDocumentCategoryFilterRequest: () =>
		set({ documentCategoryFilterRequest: null }),
	filterStructuredWorkspaces: (workspaceId) => {
		beginMobileNavigation();
		get().setLibraryView("structured-workspaces");
		set({ structuredWorkspaceFilterRequest: { workspaceId } });
	},
	clearStructuredWorkspaceFilterRequest: () =>
		set({ structuredWorkspaceFilterRequest: null }),
	toggleLibrary: () =>
		set((s) => {
			beginMobileNavigation();
			const libraryOpen = s.settingsOpen ? true : !s.libraryOpen;
			localStorage.setItem("maket-library-open", String(libraryOpen));
			return { libraryOpen, settingsOpen: false };
		}),
	toggleLibraryPinned: () =>
		set((s) => {
			const libraryPinned = !s.libraryPinned;
			const libraryOpen = s.libraryPinned ? false : s.libraryOpen;
			localStorage.setItem("maket-library-pinned", String(libraryPinned));
			localStorage.setItem("maket-library-open", String(libraryOpen));
			return { libraryPinned, libraryOpen };
		}),
	closeLastPanel: () =>
		set((s) => {
			beginMobileReturn();
			if (s.settingsOpen) return { settingsOpen: false };
			if (s.libraryOpen) {
				localStorage.setItem("maket-library-open", "false");
				return { libraryOpen: false };
			}
			return {};
		}),
	toggleSettings: () =>
		set((s) => {
			if (s.settingsOpen) beginMobileReturn();
			else beginMobileNavigation();
			const settingsOpen = !s.settingsOpen;
			if (settingsOpen) localStorage.setItem("maket-library-open", "false");
			return {
				settingsOpen,
				libraryOpen: settingsOpen ? false : s.libraryOpen,
			};
		}),
	closeSettings: () => {
		beginMobileReturn();
		set({ settingsOpen: false });
	},
	setWorkspaceView: (workspaceView) => {
		localStorage.setItem("maket-workspace-view", workspaceView);
		set({ workspaceView, settingsOpen: false });
	},
	setThemeMode: (themeMode) => {
		const darkMode = resolveDarkMode(themeMode);
		applyColorScheme(darkMode);
		set({ themeMode, darkMode });
		sendSettings({ themeMode });
	},
	setDarkMode: (darkMode) => get().setThemeMode(darkMode ? "dark" : "light"),
	toggleDarkMode: () => get().setThemeMode(get().darkMode ? "light" : "dark"),
	setAccentColor: (value) => {
		const accentColor = normalizeAccentColor(value);
		applyAccentColor(accentColor);
		set({ accentColor });
		sendSettings({ accentColor });
	},
	setLocked: (locked) => set({ locked }),
	setZoom: (zoom) => set({ zoom }),
	setAutoFocusFit: (autoFocusFit) => {
		setAutomaticRepositioningEnabled(autoFocusFit);
		set({ autoFocusFit });
		sendSettings({ autoFocusFit });
	},
	setDocumentLabelPosition: (documentLabelPosition) => {
		set({ documentLabelPosition });
		sendSettings({ documentLabelPosition });
	},
	applySettings: (settings) => {
		const accentColor = normalizeAccentColor(settings.accentColor);
		const darkMode = resolveDarkMode(settings.themeMode);
		setAutomaticRepositioningEnabled(settings.autoFocusFit);
		applyColorScheme(darkMode);
		applyAccentColor(accentColor);
		set({
			themeMode: settings.themeMode,
			darkMode,
			accentColor,
			autoFocusFit: settings.autoFocusFit,
			documentLabelPosition: settings.documentLabelPosition,
			settingsHydrated: true,
		});
	},
	addPending: (msg) => {
		const state = get();
		const docName =
			"docName" in msg ? msg.docName : (state.focusedDocName ?? undefined);
		return sendAnnotationCreate({ ...msg, docName });
	},
	editPending: (id, text) => sendAnnotationEdit(id, text),
	removePending: (id) => {
		return wsSend({ type: "annotation_remove", id });
	},
	openMessageField: (anchor) => {
		beginMobileNavigation();
		set({
			messageAnchor: anchor,
			selectedIds: anchor.elementId ? [anchor.elementId] : [],
		});
	},
	closeMessageField: () => {
		beginMobileReturn();
		set({ messageAnchor: null, selectedIds: [] });
	},

	// Deprecated — calls upsertDoc for backward compat
	setServerState: (doc, docList, charteCss) => {
		if (doc) get().upsertDoc(doc, docList, charteCss);
		else set({ docList });
	},
}));

// ---- Selectors ----

/** The focused document (what the workspace header, canvas and exchanges operate on) */
export const useFocusedDoc = () =>
	useStore(
		useShallow((s) =>
			s.focusedDocName ? (s.docs.get(s.focusedDocName) ?? null) : null,
		),
	);

/** Workspace doc names (stable array ref via shallow compare) */
export const useWorkspaceDocNames = () =>
	useStore(useShallow((s) => s.workspaceDocNames));

/** Get a single doc by name (for WorkspaceDoc component) */
export function useDocByName(name: string) {
	return useStore(useShallow((s) => s.docs.get(name) ?? null));
}

/** Effective cursor of a page (null when the page has no data source). */
export function useCursorFor(docName: string | null, pageIndex: number) {
	return useStore(
		useShallow((s) => (docName ? cursorForPage(s, docName, pageIndex) : null)),
	);
}

/** Remembers the document and page being read whenever the focus moves. */
useStore.subscribe((state) => {
	const docName = state.focusedDocName;
	if (!docName || !state.docs.has(docName)) return;
	const current = state.readingPosition;
	if (
		current?.docName === docName &&
		current.pageIndex === state.focusedPageIndex
	)
		return;
	const position = { docName, pageIndex: state.focusedPageIndex, offset: 0 };
	saveReadingPosition(position);
	useStore.setState({ readingPosition: position });
});
