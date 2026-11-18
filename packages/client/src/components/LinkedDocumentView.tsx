import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useT } from "../i18n/useT";
import { useStore } from "../store/useStore";
import { sendLoadDoc, sendLoadLinkedDoc } from "../store/ws";
import { ReaderSurface, scrollToReadingPage } from "./ReadingWorkspace";
import { collectionPageViews } from "./WorkspaceDoc";

/** A document-only entry point for a caller such as the TRUST mobile extension. */
// This view is the client composition boundary between the linked route, Zustand and the existing reader.
// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
export function LinkedDocumentView({ documentId }: { documentId: string }) {
	const t = useT();
	const connected = useStore((state) => state.connected);
	const ready = useStore((state) => state.settingsHydrated);
	const missing = useStore(
		(state) => state.missingLinkedDocumentId === documentId,
	);
	const docs = useStore((state) => state.docs);
	const focusedDocName = useStore((state) => state.focusedDocName);
	const requested = useRef<string | null>(null);
	const [pageIndex, setPageIndex] = useState(0);
	const [timedOut, setTimedOut] = useState(false);
	const sourceDocument = [...docs.values()].find(
		(entry) => entry.id === documentId,
	);
	const [linkedName, setLinkedName] = useState<string | null>(null);
	useEffect(() => {
		if (sourceDocument) setLinkedName(sourceDocument.name);
	}, [sourceDocument]);
	const doc =
		(requested.current ? docs.get(focusedDocName ?? "") : undefined) ??
		sourceDocument;
	const collections = useStore((state) => state.collections);
	const pageLabel = t("page");
	const rowLabel = t("collection_row_lower");
	const pageTotal = useMemo(
		() =>
			doc
				? collectionPageViews(
						doc,
						collections,
						{},
						{},
						{ page: pageLabel, row: rowLabel },
						"reader",
					).length
				: 0,
		[collections, doc, pageLabel, rowLabel],
	);

	useEffect(() => {
		const previous = useStore.getState().readOnly;
		useStore.setState({ readOnly: true });
		return () => useStore.setState({ readOnly: previous });
	}, []);

	useEffect(() => {
		if (!connected) {
			requested.current = null;
			return;
		}
		if (!ready || requested.current === documentId) return;
		if (sendLoadLinkedDoc(documentId, linkOwner()))
			requested.current = documentId;
	}, [connected, ready, documentId]);

	useEffect(() => {
		if (!requested.current || doc) return;
		const timeout = window.setTimeout(() => setTimedOut(true), 10_000);
		return () => window.clearTimeout(timeout);
	}, [doc]);

	if (missing && !doc) {
		return (
			<div className="grid h-full place-items-center px-6 text-center text-text-2">
				{t("linked_document_not_found")}
			</div>
		);
	}
	if (timedOut && !doc) {
		return (
			<div className="grid h-full place-items-center px-6 text-center text-text-2">
				{t("linked_document_unavailable")}
			</div>
		);
	}
	if (!doc) {
		return (
			<div className="grid h-full place-items-center text-text-2" role="status">
				{t("loading")}
			</div>
		);
	}
	const showPage = (next: number) => {
		const index = Math.max(0, Math.min(pageTotal - 1, next));
		setPageIndex(index);
		scrollToReadingPage(doc.name, index);
	};
	return (
		<div data-linked-document={doc.id} className="relative h-full w-full">
			<header className="fixed inset-x-0 top-0 z-[var(--z-bar)] flex min-h-14 items-center gap-3 border-b border-border bg-panel/95 px-4 pt-[env(safe-area-inset-top)] backdrop-blur-lg">
				{doc.id !== documentId && linkedName && (
					<button
						type="button"
						aria-label={t("linked_document_back")}
						title={t("linked_document_back")}
						className="grid h-10 w-10 shrink-0 place-items-center rounded-md hover:bg-input"
						onClick={() => {
							sendLoadDoc(linkedName, linkOwner());
							setPageIndex(0);
						}}
					>
						<ChevronLeft size={19} />
					</button>
				)}
				<h1 className="min-w-0 flex-1 truncate text-sm font-semibold text-text-1">
					{doc.name}
				</h1>
				{pageTotal > 1 && (
					<div className="flex shrink-0 items-center gap-1 text-sm text-text-2">
						<button
							type="button"
							aria-label={t("previous_page")}
							disabled={pageIndex === 0}
							onClick={() => showPage(pageIndex - 1)}
							className="grid h-10 w-10 place-items-center rounded-md disabled:opacity-40"
						>
							<ChevronLeft size={19} />
						</button>
						<span
							aria-live="polite"
							className="min-w-12 text-center tabular-nums"
						>
							{pageIndex + 1}/{pageTotal}
						</span>
						<button
							type="button"
							aria-label={t("next_page")}
							disabled={pageIndex >= pageTotal - 1}
							onClick={() => showPage(pageIndex + 1)}
							className="grid h-10 w-10 place-items-center rounded-md disabled:opacity-40"
						>
							<ChevronRight size={19} />
						</button>
					</div>
				)}
			</header>
			<ReaderSurface
				key={doc.id}
				doc={doc}
				dataSource="connected"
				barPosition="top"
				onVisiblePage={(index) => setPageIndex(index)}
				onNavigatePage={showPage}
			/>
		</div>
	);
}

/** The Workspace and collection the reading link names in its address. */
function linkOwner():
	| { workspaceId: string; collectionId?: string }
	| undefined {
	const params = new URLSearchParams(window.location.search);
	const workspaceId = params.get("workspace");
	const collectionId = params.get("collection");
	return workspaceId
		? { workspaceId, ...(collectionId ? { collectionId } : {}) }
		: undefined;
}
