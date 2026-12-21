import { categoryPathContains, normalizeCategoryPath } from "@maket/shared";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useT } from "../i18n/useT";
import { useMobileHistoryState } from "../lib/mobileHistory";
import { pinnedDocuments } from "../lib/pinnedDocuments";
import type { DocSummary } from "../store/types";
import { useStore, useWorkspaceDocNames } from "../store/useStore";
import { sendPinDoc, wsSend } from "../store/ws";
import { requestExplicitFit } from "../store/zoomBridge";
import { BulkActionBar } from "./docs/BulkActionBar";
import { CategoryPicker } from "./docs/CategoryPicker";
import {
	categoryRenameDestination,
	useCategoryMove,
} from "./docs/categoryMove";
import {
	buildCategoryTree,
	categoryPathsForDocs,
	collapsedPathsOutsideScope,
	visibleDocOrder,
} from "./docs/categoryTree";
import { createDocItemProps } from "./docs/DocItem";
import { buildCategoryModels, DocsCategory } from "./docs/DocsCategory";
import { createToolbarModel, DocsToolbar } from "./docs/DocsToolbar";
import { importMaketBundle } from "./docs/docsImportExport";
import {
	clearCategoryFilters,
	matchesQuery,
	parseQuery,
} from "./docs/docsQuery";
import { createBulkActions, handleDocSelection } from "./docs/docsSelection";
import { PinnedDocs } from "./docs/PinnedDocs";
import type { DocsTabModel, RowMode, View } from "./docs/types";
import { COLLAPSED_KEY, VIEW_KEY } from "./docs/types";
import { LibraryToolbar } from "./shared/LibraryToolbar";
import { showLibraryScrollActivity } from "./shared/libraryScroll";

function loadCollapsed(): Set<string> {
	try {
		const raw = localStorage.getItem(COLLAPSED_KEY);
		if (!raw) return new Set();
		const arr = JSON.parse(raw);
		return Array.isArray(arr) ? new Set(arr.map(String)) : new Set();
	} catch {
		return new Set();
	}
}

function saveCollapsed(set: Set<string>): void {
	try {
		localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...set]));
	} catch {}
}

export function DocsTab({ onNavigate }: { onNavigate?: () => void } = {}) {
	const model = useDocsTabModel(onNavigate);
	return <DocsTabView model={model} />;
}

// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
// Docs tab shell adapter: useDocsTabModel's job is to wire store, WS load,
// selection, and pure factories (toolbar/category/item). Cross-owner calls
// are composition, not logic that should move into documents or the store.
function useDocsTabModel(onNavigate?: () => void): DocsTabModel {
	const t = useT();
	const docList = useStore((state) => state.docList);
	const workspaceDocNames = useWorkspaceDocNames();
	const focusedDocName = useStore((state) => state.focusedDocName);
	const readOnly = useStore((state) => state.readOnly);
	const closeWorkspaceDocuments = useStore(
		(state) => state.closeWorkspaceDocuments,
	);
	const openWorkspaceDocument = useStore(
		(state) => state.openWorkspaceDocument,
	);
	const [menuFor, setMenuFor] = useState<string | null>(null);
	const [categoryMenuFor, setCategoryMenuFor] = useState<string | null>(null);
	const [categoryRenameFor, setCategoryRenameFor] = useState<string | null>(
		null,
	);
	const [modeFor, setModeFor] = useState<{
		name: string;
		mode: RowMode;
	} | null>(null);
	const [collapsed, setCollapsed] = useState<Set<string>>(() =>
		loadCollapsed(),
	);
	const [dragOverCat, setDragOverCat] = useState<string | null>(null);
	const [draggingName, setDraggingName] = useState<string | null>(null);
	const [view, setView] = usePersistedDocsView();
	const [selected, setSelected] = useState<Set<string>>(new Set());
	const [lastClicked, setLastClicked] = useState<string | null>(null);
	const importState = useMaketImport(t);
	useClearSelectionOnEscape(selected.size, () => setSelected(new Set()));
	const {
		search,
		setSearch,
		categoryScope,
		setCategoryScope,
		query,
		filtered,
		visibleCollapsed,
	} = useDocumentFilters(docList, collapsed);
	const pinned = pinnedDocuments(filtered);
	const categoryTree = buildCategoryTree(
		filtered.filter((doc) => !doc.pinnedAt),
	);
	const categoryPaths = categoryPathsForDocs(docList);
	const categoryMove = useCategoryMove(
		categoryPaths,
		(target, category) => {
			if (target.kind !== "document") return;
			wsSend({ type: "update_meta", docName: target.name, category });
		},
		sendCategoryMove,
	);
	const openDocNames = new Set(workspaceDocNames);
	const flatOrder = [
		...pinned.map((doc) => doc.name),
		...visibleDocOrder(categoryTree, visibleCollapsed),
	];
	const clearSelection = () => setSelected(new Set());
	const isOnWorkspace = (name: string) => workspaceDocNames.includes(name);
	const openDoc = (name: string) => {
		if (isOnWorkspace(name)) closeWorkspaceDocuments([name]);
		else {
			openWorkspaceDocument(name);
			onNavigate?.();
		}
	};
	const focusDoc = (name: string) => {
		flushSync(() => {
			openWorkspaceDocument(name);
			onNavigate?.();
		});
		if (useStore.getState().workspaceView === "canvas")
			requestExplicitFit({ docName: name });
	};

	const selection = {
		selected,
		setSelected,
		lastClicked,
		setLastClicked,
		flatOrder,
		openDoc,
		clearSelection,
	};
	const rowClick = (name: string, event: React.MouseEvent) =>
		handleDocSelection(name, event, selection);

	const bulkActions = createBulkActions(docList, selected, clearSelection);
	const itemFor = (doc: DocSummary) =>
		createDocItemProps({
			doc,
			docList,
			selected,
			menuFor,
			modeFor,
			draggingName,
			isOnWorkspace,
			isFocused: (name) => focusedDocName === name,
			focusDoc,
			setMenuFor,
			setModeFor,
			setDraggingName,
			setDragOverCat,
			rowClick,
			requestMoveCategory: (doc) =>
				categoryMove.requestItemMove({
					kind: "document",
					name: doc.name,
					category: doc.category,
				}),
			canPin: !readOnly,
			setPinned: sendPinDoc,
		});
	return {
		toolbar: createToolbarModel({
			search,
			setSearch,
			categoryScope,
			clearCategoryScope: () => setCategoryScope(null),
			categories: categoryPaths,
			query,
			view,
			setView,
			importState,
		}),
		pinned: { docs: pinned, view, itemFor },
		categories: buildCategoryModels({
			nodes: categoryTree,
			collapsed: visibleCollapsed,
			toggleCategory: (cat) => toggleCollapsedCategory(cat, setCollapsed),
			dragOverCat,
			setDragOverCat,
			setDraggingName,
			categoryMenuFor,
			setCategoryMenuFor,
			categoryRenameFor,
			setCategoryRenameFor,
			requestCategoryMove: categoryMove.requestCategoryMove,
			renameCategory: (source, nextName) => {
				const destination = categoryRenameDestination(source, nextName);
				if (destination) sendCategoryMove(source, destination);
			},
			docList,
			openDocNames,
			view,
			itemFor,
		}),
		empty: filtered.length === 0,
		selected,
		bulk: {
			model: { selected, docList },
			actions: bulkActions,
		},
		movePicker: categoryMove.model,
	};
}

function sendCategoryMove(source: string, destination: string) {
	if (destination === source) return;
	wsSend({ type: "move_category", source, destination });
}

function useDocumentFilters(
	docList: ReturnType<typeof useStore.getState>["docList"],
	collapsed: Set<string>,
) {
	const [search, setSearch] = useMobileHistoryState(
		"library:docs-search",
		"",
		"context",
	);
	const [categoryScope, setCategoryScope] = useState<string | null>(null);
	const request = useStore((state) => state.documentCategoryFilterRequest);
	const clearRequest = useStore(
		(state) => state.clearDocumentCategoryFilterRequest,
	);
	useApplyDocumentCategoryFilter({
		request,
		clearRequest,
		setSearch,
		setCategoryScope,
	});
	const query = parseQuery(search, { deferLastFilterToken: true });
	const filtered = docList.filter(
		(doc) =>
			(!categoryScope || categoryPathContains(doc.category, categoryScope)) &&
			matchesQuery(doc, query),
	);
	return {
		search,
		setSearch,
		categoryScope,
		setCategoryScope,
		query,
		filtered,
		visibleCollapsed: collapsedPathsOutsideScope(collapsed, categoryScope),
	};
}

function useApplyDocumentCategoryFilter({
	request,
	clearRequest,
	setSearch,
	setCategoryScope,
}: {
	request: { path: string } | null;
	clearRequest: () => void;
	setSearch: React.Dispatch<React.SetStateAction<string>>;
	setCategoryScope: React.Dispatch<React.SetStateAction<string | null>>;
}) {
	useEffect(() => {
		if (!request) return;
		setSearch((current) => clearCategoryFilters(current));
		setCategoryScope(
			request.path.trim() ? normalizeCategoryPath(request.path) : null,
		);
		clearRequest();
	}, [clearRequest, request, setCategoryScope, setSearch]);
}

function usePersistedDocsView() {
	const [view, setView] = useState<View>(() => {
		const stored = localStorage.getItem(VIEW_KEY);
		return stored === "grid" ? "grid" : "list";
	});
	const setViewAndPersist = (next: View) => {
		setView(next);
		try {
			localStorage.setItem(VIEW_KEY, next);
		} catch {}
	};
	return [view, setViewAndPersist] as const;
}

function useClearSelectionOnEscape(size: number, clear: () => void) {
	useEffect(() => {
		if (size === 0) return;
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") clear();
		};
		document.addEventListener("keydown", onKey);
		return () => document.removeEventListener("keydown", onKey);
	}, [clear, size]);
}

function useMaketImport(t: ReturnType<typeof useT>) {
	const importInputRef = useRef<HTMLInputElement>(null);
	const [importError, setImportError] = useState<string | null>(null);
	const [importDrag, setImportDrag] = useState(false);

	const handleImportFile = async (file: File) => {
		setImportError(null);
		const res = await importMaketBundle(file);
		if (!res.ok) {
			setImportError(t("import_maket_error", { message: res.message }));
		}
	};

	return {
		importInputRef,
		importError,
		importDrag,
		setImportError,
		setImportDrag,
		handleImportFile,
	};
}

function toggleCollapsedCategory(
	cat: string,
	setCollapsed: React.Dispatch<React.SetStateAction<Set<string>>>,
) {
	setCollapsed((prev) => {
		const next = new Set(prev);
		if (next.has(cat)) next.delete(cat);
		else next.add(cat);
		saveCollapsed(next);
		return next;
	});
}

function DocsTabView({ model }: { model: DocsTabModel }) {
	const t = useT();
	return (
		<div className="h-full min-h-0 flex flex-col overflow-hidden">
			<CategoryPicker model={model.movePicker} />
			<LibraryToolbar>
				<DocsToolbar model={model.toolbar} />
			</LibraryToolbar>
			<div
				data-documents-scroll
				onScroll={showLibraryScrollActivity}
				className="library-scroll-area flex-1 min-h-0 overflow-x-hidden overflow-y-auto p-2.5"
			>
				<PinnedDocs model={model.pinned} />
				{model.categories.map((category) => (
					<DocsCategory key={category.path} model={category} />
				))}
				{model.empty && (
					<div className="px-4 py-6 text-center text-base text-text-3">
						{t("no_document")}
					</div>
				)}
			</div>
			{model.selected.size > 0 && (
				<div className="shrink-0 px-2">
					<BulkActionBar {...model.bulk} />
				</div>
			)}
		</div>
	);
}
