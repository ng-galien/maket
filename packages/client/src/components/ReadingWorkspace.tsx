import {
	Check,
	ChevronDown,
	ChevronLeft,
	ChevronRight,
	CopyX,
	ListX,
	Minus,
	Pin,
	Plus,
	X,
} from "lucide-react";
import type {
	FocusEvent as ReactFocusEvent,
	KeyboardEvent as ReactKeyboardEvent,
	ReactNode,
	RefObject,
} from "react";
import {
	useCallback,
	useEffect,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";
import { useT } from "../i18n/useT";
import { useMobileHistoryState } from "../lib/mobileHistory";
import { pinnedDocuments } from "../lib/pinnedDocuments";
import { exitReadingSession } from "../store/readingSession";
import type { DocSummary, Document } from "../store/types";
import { useFocusedDoc, useStore } from "../store/useStore";
import { AnnotationToggle } from "./AnnotationToggle";
import { DocumentOutputButtons } from "./DocumentOutputControls";
import { Popover } from "./Popover";
import { PAGE_LINK_EVENT, type PageLinkEvent } from "./page-link-navigation";
import type { PresentationDataSource } from "./presentation-policy";
import { Tooltip } from "./shared/Tooltip";
import { READER_ICON_BUTTON_CLASS } from "./shared/toolbarButtonStyles";
import {
	collectionPageViews,
	type PageView,
	WorkspaceDoc,
} from "./WorkspaceDoc";

const CSS_PX_PER_MM = 96 / 25.4;
const MIN_GUTTER = 12;
const WIDE_GUTTER = 24;
const READER_ZOOM_STEP = 0.1;
const READER_MIN_SCALE = 0.25;
const READER_MAX_SCALE = 2;
const READER_WHEEL_ZOOM_RATE = 0.01;
const READER_WHEEL_DELTA_LIMIT = 25;
/** Side gutter of a list-and-detail pane at fit, in CSS px: wider than the
 * 6 px half of the separator handle that overlaps each pane, so the page edge
 * stays visible beside the separator. */
export const READER_PANE_GUTTER = 8;

/** `fill`: the page width equals the pane width less its gutters, enlarging
 * or reducing. `shrink`: same, but a page narrower than the viewport keeps
 * its natural size. `actual`: the page keeps its real size. */
export type ReaderFit = "fill" | "shrink" | "actual";

export function readerGutter(viewportWidth: number, fit: ReaderFit): number {
	if (fit !== "shrink") return READER_PANE_GUTTER;
	return viewportWidth < 640 ? MIN_GUTTER : WIDE_GUTTER;
}

export function readingScale(
	viewportWidth: number,
	canvasWidthMm: number,
	fit: ReaderFit = "shrink",
): number {
	if (fit === "actual") return 1;
	const gutter = readerGutter(viewportWidth, fit);
	const available = Math.max(1, viewportWidth - gutter * 2);
	const scale = available / (canvasWidthMm * CSS_PX_PER_MM);
	return fit === "fill" ? scale : Math.min(1, scale);
}

export function ReadingWorkspace({ shell = false }: { shell?: boolean } = {}) {
	const model = useConnectedReaderModel(shell);
	if (!model) return null;
	return (
		<div className="relative h-full w-full">
			<ReaderSurface
				key={model.doc.id || model.doc.name}
				doc={model.doc}
				dataSource="connected"
				barPosition={shell ? undefined : "top"}
				initialPageIndex={model.initialReaderPageIndex}
				readingMemory={{
					initialPageOffset: model.initialPageOffset,
					pageIndex: model.bar.pageIndex,
					onOffset: model.onReadingOffset,
				}}
				onVisiblePage={model.onVisiblePage}
				onNavigatePage={model.bar.onPageChange}
			/>
			{!shell && <ReaderBar model={model.bar} />}
			{!shell && <Popover />}
		</div>
	);
}

interface ReaderBarModel {
	position: "top" | "bottom";
	documents: DocumentPickerItem[];
	docName: string;
	pageIndex: number;
	pageTotal: number;
	pageLabel: string;
	onDocumentChange: (name: string) => void;
	onPageChange: (pageIndex: number) => void;
	onExit: () => void;
}

interface ConnectedReaderModel {
	doc: Document;
	initialReaderPageIndex: number;
	initialPageOffset: number;
	onVisiblePage: (logicalIndex: number, sourcePageIndex: number) => void;
	onReadingOffset: (sourcePageIndex: number, offset: number) => void;
	bar: ReaderBarModel;
}

// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
// This hook is the connected Reader shell adapter: it composes Zustand selectors and navigation commands while ReaderSurface owns presentation.
function useConnectedReaderModel(shell: boolean): ConnectedReaderModel | null {
	const doc = useFocusedDoc();
	const collections = useStore((state) => state.collections);
	const workspaceDocNames = useStore((state) => state.workspaceDocNames);
	const docs = useStore((state) => state.docs);
	const docList = useStore((state) => state.docList);
	const focusedPageIndex = useStore((state) => state.focusedPageIndex);
	const openWorkspaceDocument = useStore(
		(state) => state.openWorkspaceDocument,
	);
	const setFocusedPage = useStore((state) => state.setFocusedPage);
	const { initialPageOffset, onReadingOffset } = useReadingOffsetMemory(
		doc?.name ?? null,
	);
	const t = useT();
	const pageLabel = t("page");
	const rowLabel = t("collection_row_lower");
	const pageViews = useMemo(
		() =>
			doc
				? collectionPageViews(
						doc,
						collections,
						{},
						{},
						{ page: pageLabel, row: rowLabel },
						"reader",
					)
				: [],
		[collections, doc, pageLabel, rowLabel],
	);
	const initialReaderPageIndex = Math.max(
		0,
		pageViews.findIndex((view) => view.pageIndex === focusedPageIndex),
	);
	const [readerPageIndex, setReaderPageIndex] = useState(
		initialReaderPageIndex,
	);

	useEffect(() => {
		const firstMatchingPage = pageViews.findIndex(
			(view) => view.pageIndex === focusedPageIndex,
		);
		setReaderPageIndex(Math.max(0, firstMatchingPage));
	}, [doc?.name, focusedPageIndex, pageViews]);

	const showReaderPage = useCallback(
		(logicalIndex: number, behavior: ScrollBehavior = "smooth") => {
			if (!doc || pageViews.length === 0) return;
			const nextIndex = Math.max(
				0,
				Math.min(pageViews.length - 1, logicalIndex),
			);
			const sourcePageIndex = pageViews[nextIndex]?.pageIndex ?? 0;
			setReaderPageIndex(nextIndex);
			setFocusedPage(doc.name, sourcePageIndex);
			requestAnimationFrame(() =>
				scrollToReadingPage(doc.name, nextIndex, preferredScroll(behavior)),
			);
		},
		[doc, pageViews, setFocusedPage],
	);

	const returnToCanvasView = useCallback(() => {
		if (!shell) exitReadingSession();
	}, [shell]);
	const handleVisiblePage = useCallback(
		(logicalIndex: number, sourcePageIndex: number) => {
			if (!doc) return;
			setReaderPageIndex(logicalIndex);
			setFocusedPage(doc.name, sourcePageIndex);
		},
		[doc, setFocusedPage],
	);
	useReadingKeyboard({
		pageCount: pageViews.length,
		pageIndex: readerPageIndex,
		onPageChange: showReaderPage,
		onExit: returnToCanvasView,
	});

	if (!doc) return null;
	const documents = readerDocuments(docList, workspaceDocNames, docs);
	return {
		doc,
		initialReaderPageIndex,
		initialPageOffset,
		onVisiblePage: handleVisiblePage,
		onReadingOffset,
		bar: {
			position: "top",
			documents,
			docName: doc.name,
			pageIndex: readerPageIndex,
			pageTotal: pageViews.length,
			pageLabel: readerPageName(
				doc,
				pageViews[readerPageIndex],
				readerPageIndex,
				t("reader_empty_collection"),
			),
			onDocumentChange: (name) => openWorkspaceDocument(name),
			onPageChange: showReaderPage,
			onExit: returnToCanvasView,
		},
	};
}

/** The remembered offset into the page being read, for a reader showing
 * `docName`, and the callback that keeps it up to date. */
export function useReadingOffsetMemory(docName: string | null) {
	const setReadingOffset = useStore((state) => state.setReadingOffset);
	const initialPageOffset = useStore((state) =>
		docName &&
		state.focusedDocName === docName &&
		state.readingPosition?.docName === docName &&
		state.readingPosition.pageIndex === state.focusedPageIndex
			? state.readingPosition.offset
			: 0,
	);
	const onReadingOffset = useCallback(
		(sourcePageIndex: number, offset: number) => {
			if (docName) setReadingOffset(docName, sourcePageIndex, offset);
		},
		[docName, setReadingOffset],
	);
	return { initialPageOffset, onReadingOffset };
}

/** Reader navigation order: pinned documents first, most recently pinned
 * first, then the other open workspace documents in workspace order. */
function readerDocuments(
	docList: DocSummary[],
	workspaceDocNames: string[],
	docs: Map<string, Document>,
): DocumentPickerItem[] {
	const pinned = pinnedDocuments(docList).map((summary) => ({
		name: summary.name,
		category: summary.category,
		pinned: true,
	}));
	const pinnedNames = new Set(pinned.map((item) => item.name));
	const open = workspaceDocNames.flatMap((name) => {
		const workspaceDoc = docs.get(name);
		return workspaceDoc && !pinnedNames.has(name)
			? [{ name: workspaceDoc.name, category: workspaceDoc.category }]
			: [];
	});
	return [...pinned, ...open];
}

export function ReaderSurface({
	doc,
	dataSource,
	embedded = false,
	barPosition,
	initialPageIndex = 0,
	readingMemory = null,
	onVisiblePage,
	onNavigatePage,
	status,
	canvasNavigation = false,
	zoomControls = true,
	rememberZoom = true,
	fit = "shrink",
	onZoomChange,
}: {
	doc: Document;
	dataSource: PresentationDataSource;
	embedded?: boolean;
	barPosition?: "top" | "bottom";
	initialPageIndex?: number;
	/** Connected readers resume and record their offset; others pass none. */
	readingMemory?: ReadingMemory | null;
	onVisiblePage?: (logicalIndex: number, sourcePageIndex: number) => void;
	/** Show a logical reader page; page links inside the document use it. */
	onNavigatePage: (logicalIndex: number) => void;
	status?: ReactNode;
	/** Workspace navigation uses wheel zoom; reading keeps native scrolling. */
	canvasNavigation?: boolean;
	/** Collection panes expose compact controls in their own header. */
	zoomControls?: boolean;
	/** Collection panes start fitted instead of inheriting a previous canvas zoom. */
	rememberZoom?: boolean;
	/** Collection panes of the list-and-detail layout fill their width. */
	fit?: ReaderFit;
	onZoomChange?: (scale: number) => void;
}) {
	const scrollRef = useRef<HTMLDivElement>(null);
	const initiallyPositioned = useRef(false);
	const responsive = doc.meta?.responsive === true && !canvasNavigation;
	const board = useReaderBoard({
		doc,
		rootRef: scrollRef,
		canvasNavigation,
		rememberZoom: responsive ? false : rememberZoom,
		fit: responsive ? "actual" : fit,
	});
	useEffect(() => onZoomChange?.(board.scale), [board.scale, onZoomChange]);
	useEffect(() => {
		const reset = (event: Event) => {
			if ((event as CustomEvent<string>).detail === doc.name) board.reset();
		};
		window.addEventListener("maket:reader-fit", reset);
		return () => window.removeEventListener("maket:reader-fit", reset);
	}, [doc.name, board.reset]);

	const initialOffset = useRef(readingMemory?.initialPageOffset ?? 0);
	useLayoutEffect(() => {
		if (initiallyPositioned.current) return;
		const frame = requestAnimationFrame(() => {
			initiallyPositioned.current = true;
			const root = scrollRef.current;
			const page = root
				? readerPageElement(root, doc.name, initialPageIndex)
				: undefined;
			if (!root || !page || !initialOffset.current) {
				scrollToReadingPage(doc.name, initialPageIndex, "auto");
				return;
			}
			const bounds = page.getBoundingClientRect();
			root.scrollTop +=
				bounds.top -
				root.getBoundingClientRect().top +
				initialOffset.current * bounds.height;
		});
		return () => cancelAnimationFrame(frame);
	}, [doc.name, initialPageIndex]);
	useReadingOffset({
		doc,
		rootRef: scrollRef,
		positioned: initiallyPositioned,
		memory: readingMemory,
	});

	useVisiblePage({ doc, rootRef: scrollRef, onVisiblePage });
	useReaderPageLinks({ doc, rootRef: scrollRef, onNavigatePage });

	const toolbarClearance = barPosition
		? barPosition === "top"
			? "pt-16 pb-6 sm:pt-20 sm:pb-8"
			: "pt-6 pb-16 sm:pt-8 sm:pb-20"
		: embedded
			? "py-0"
			: "py-6 sm:py-8";

	return (
		<div
			ref={scrollRef}
			data-reading-workspace
			data-reader-appearance={embedded ? "embed" : "app"}
			data-responsive-reading={responsive ? "true" : undefined}
			data-bar-position={barPosition}
			data-reader-pannable={board.pannable ? "" : undefined}
			data-reader-panning={board.panning ? "" : undefined}
			style={
				embedded
					? undefined
					: { paddingLeft: board.gutter, paddingRight: board.gutter }
			}
			className={`absolute inset-0 overflow-auto ${embedded ? "bg-transparent px-0" : "bg-[var(--color-app)]"} ${toolbarClearance} ${board.panning ? "cursor-grabbing" : board.pannable ? "cursor-grab" : ""}`}
		>
			{status}
			<div
				className={`mx-auto flex min-h-full ${responsive ? "w-full" : "w-max min-w-full"} justify-center`}
			>
				<div
					data-reader-zoom
					style={{
						zoom: board.scale,
						...(responsive ? { width: "100%" } : {}),
					}}
				>
					<WorkspaceDoc
						docName={doc.name}
						zoomK={1}
						showDocumentLabel={false}
						showPageLabels
						surface="reader"
						dataSource={dataSource}
						responsive={responsive}
					/>
				</div>
			</div>
			{zoomControls && !canvasNavigation && (
				<ReaderZoomControls
					zoom={board}
					variant={embedded ? "minimal" : "bar"}
					position={barPosition === "bottom" ? "top" : "bottom"}
				/>
			)}
		</div>
	);
}

function readerPageElement(
	root: HTMLElement,
	docName: string,
	logicalPageIndex: number,
): HTMLElement | undefined {
	return readingPageElements(root, docName).find(
		(element) => Number(element.dataset.readerPageIndex) === logicalPageIndex,
	);
}

/** Where a connected reader resumes, and how it reports its offset. */
export interface ReadingMemory {
	/** Remembered distance into the initial page, as a fraction of its height. */
	initialPageOffset: number;
	/** Logical page whose offset `onOffset` reports. */
	pageIndex: number;
	onOffset: (sourcePageIndex: number, offset: number) => void;
}

/** Reports how far the reader sits into its current page, after scrolling
 * settles and whenever the current page changes. */
function useReadingOffset({
	doc,
	rootRef,
	positioned,
	memory,
}: {
	doc: Document;
	rootRef: RefObject<HTMLDivElement | null>;
	positioned: RefObject<boolean>;
	memory: ReadingMemory | null;
}) {
	const pageIndex = memory?.pageIndex;
	const onReadingOffset = memory?.onOffset;
	useEffect(() => {
		const root = rootRef.current;
		if (!root || !onReadingOffset || pageIndex === undefined) return;
		const report = () => {
			if (!positioned.current) return;
			const page = readerPageElement(root, doc.name, pageIndex);
			const sourcePageIndex = Number(page?.dataset.pageView);
			if (!page || !Number.isInteger(sourcePageIndex)) return;
			const bounds = page.getBoundingClientRect();
			if (bounds.height <= 0) return;
			const offset =
				(root.getBoundingClientRect().top - bounds.top) / bounds.height;
			onReadingOffset(sourcePageIndex, offset);
		};
		let timer: ReturnType<typeof setTimeout> | undefined;
		const onScroll = () => {
			clearTimeout(timer);
			timer = setTimeout(report, 150);
		};
		report();
		root.addEventListener("scroll", onScroll, { passive: true });
		return () => {
			clearTimeout(timer);
			root.removeEventListener("scroll", onScroll);
		};
	}, [doc.name, onReadingOffset, pageIndex, positioned, rootRef]);
}

/** Follow page links dispatched by the page canvases of this surface. */
function useReaderPageLinks({
	doc,
	rootRef,
	onNavigatePage,
}: {
	doc: Document;
	rootRef: RefObject<HTMLDivElement | null>;
	onNavigatePage: (logicalIndex: number) => void;
}) {
	useEffect(() => {
		const root = rootRef.current;
		if (!root) return;
		const onPageLink = (event: Event) => {
			const { docName, pageIndex } = (event as PageLinkEvent).detail;
			if (docName !== doc.name) return;
			event.preventDefault();
			const target = readingPageElements(root, doc.name).find(
				(element) => Number(element.dataset.pageView) === pageIndex,
			);
			const logicalIndex = Number(target?.dataset.readerPageIndex);
			if (Number.isInteger(logicalIndex)) onNavigatePage(logicalIndex);
		};
		root.addEventListener(PAGE_LINK_EVENT, onPageLink);
		return () => root.removeEventListener(PAGE_LINK_EVENT, onPageLink);
	}, [doc.name, onNavigatePage, rootRef]);
}

interface ReaderBoard {
	scale: number;
	minimum: number;
	maximum: number;
	/** Side padding of the scroll root, equal to the gutter of the fit. */
	gutter: number;
	pannable: boolean;
	panning: boolean;
	zoomIn: () => void;
	zoomOut: () => void;
	reset: () => void;
}

interface ZoomAnchor {
	x: number;
	y: number;
	from: number;
	clientX?: number;
	clientY?: number;
}

/** Non-standard WebKit trackpad gesture event (Safari). */
interface WebKitGestureEvent extends UIEvent {
	scale: number;
	clientX: number;
	clientY: number;
}

const READER_ZOOM_STORAGE_PREFIX = "maket.reader.zoom:";

function storedReaderZoom(documentId: string): number | null {
	try {
		const value = Number(
			localStorage.getItem(`${READER_ZOOM_STORAGE_PREFIX}${documentId}`),
		);
		return Number.isFinite(value) && value > 0 ? value : null;
	} catch {
		return null;
	}
}

const pendingZoomWrites = new Map<string, ReturnType<typeof setTimeout>>();

function storeReaderZoom(
	documentId: string,
	scale: number | null,
	immediate = true,
): void {
	const existing = pendingZoomWrites.get(documentId);
	if (existing) {
		clearTimeout(existing);
		pendingZoomWrites.delete(documentId);
	}
	const persist = () => {
		pendingZoomWrites.delete(documentId);
		try {
			const key = `${READER_ZOOM_STORAGE_PREFIX}${documentId}`;
			if (scale === null) localStorage.removeItem(key);
			else localStorage.setItem(key, String(Math.round(scale * 1000) / 1000));
		} catch {}
	};
	if (immediate || scale === null) {
		persist();
		return;
	}
	pendingZoomWrites.set(documentId, setTimeout(persist, 150));
}

/**
 * Board presentation of the fixed-layout pages: fit within the width by
 * default, then a per-document zoom kept in this browser only. The zoom is a
 * CSS `zoom`, not a transform, so layout, scrolling and hit testing of links
 * and state controls follow the zoomed geometry natively.
 */
// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
// Reader board presentation owns its transient zoom, pan and pinch input; no document state is involved.
function useReaderBoard({
	doc,
	rootRef,
	canvasNavigation,
	rememberZoom,
	fit,
}: {
	doc: Document;
	rootRef: RefObject<HTMLDivElement | null>;
	canvasNavigation: boolean;
	rememberZoom: boolean;
	fit: ReaderFit;
}): ReaderBoard {
	const documentId = doc.id || doc.name;
	const annotating = useStore(
		(state) =>
			state.annotationDocName === doc.name &&
			!state.readOnly &&
			!doc.meta?.locked,
	);
	const [viewportWidth, setViewportWidth] = useState(0);
	const fitScale =
		viewportWidth > 0 ? readingScale(viewportWidth, doc.canvas.w, fit) : 1;
	const gutter = readerGutter(viewportWidth, fit);
	const [manualScale, setManualScale] = useState<number | null>(() =>
		rememberZoom ? storedReaderZoom(documentId) : null,
	);
	useEffect(() => {
		if (doc.meta?.responsive === true && fit === "actual") setManualScale(null);
	}, [doc.meta?.responsive, fit]);
	const [panning, setPanning] = useState(false);
	const anchorRef = useRef<ZoomAnchor | null>(null);
	const minimum = Math.min(READER_MIN_SCALE, fitScale);
	const maximum = READER_MAX_SCALE * Math.max(1, fitScale);
	const scale =
		manualScale === null
			? fitScale
			: Math.max(minimum, Math.min(maximum, manualScale));
	const scaleRef = useRef(scale);
	scaleRef.current = scale;

	const measure = useCallback(() => {
		if (!rootRef.current) return;
		setViewportWidth(rootRef.current.clientWidth);
	}, [rootRef]);

	useLayoutEffect(() => {
		measure();
		const element = rootRef.current;
		if (!element || typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(measure);
		observer.observe(element);
		return () => observer.disconnect();
	}, [measure, rootRef]);

	const zoomTo = useCallback(
		(
			next: number,
			anchor?: { clientX: number; clientY: number },
			immediatePersist = true,
		) => {
			const root = rootRef.current;
			const current = scaleRef.current;
			const bounded = Math.max(minimum, Math.min(maximum, next));
			if (root) {
				const content = root.querySelector<HTMLElement>("[data-reader-zoom]");
				const contentRect = content?.getBoundingClientRect();
				const renderedScale = Number(content?.style.zoom) || current;
				anchorRef.current =
					anchor && contentRect
						? {
								x: (anchor.clientX - contentRect.left) / renderedScale,
								y: (anchor.clientY - contentRect.top) / renderedScale,
								clientX: anchor.clientX,
								clientY: anchor.clientY,
								from: renderedScale,
							}
						: {
								x: root.clientWidth / 2,
								y: root.clientHeight / 2,
								from: renderedScale,
							};
			}
			scaleRef.current = bounded;
			setManualScale(bounded);
			if (rememberZoom) storeReaderZoom(documentId, bounded, immediatePersist);
		},
		[documentId, maximum, minimum, rememberZoom, rootRef],
	);
	const zoomIn = useCallback(
		() => zoomTo(scaleRef.current + READER_ZOOM_STEP),
		[zoomTo],
	);
	const zoomOut = useCallback(
		() => zoomTo(scaleRef.current - READER_ZOOM_STEP),
		[zoomTo],
	);
	const reset = useCallback(() => {
		anchorRef.current = null;
		setManualScale(null);
		if (rememberZoom) storeReaderZoom(documentId, null);
	}, [documentId, rememberZoom]);

	const renderedScaleRef = useRef(scale);
	useLayoutEffect(() => {
		const root = rootRef.current;
		const anchor = anchorRef.current;
		const previous = renderedScaleRef.current;
		anchorRef.current = null;
		renderedScaleRef.current = scale;
		if (root && !anchor && previous !== scale) {
			root.scrollTop *= scale / previous;
			return;
		}
		if (!root || !anchor || anchor.from === scale) return;
		if (anchor.clientX !== undefined && anchor.clientY !== undefined) {
			const bounds = root
				.querySelector<HTMLElement>("[data-reader-zoom]")
				?.getBoundingClientRect();
			if (bounds) {
				root.scrollLeft += bounds.left + anchor.x * scale - anchor.clientX;
				root.scrollTop += bounds.top + anchor.y * scale - anchor.clientY;
				return;
			}
		}
		const ratio = scale / anchor.from;
		root.scrollLeft = (root.scrollLeft + anchor.x) * ratio - anchor.x;
		root.scrollTop = (root.scrollTop + anchor.y) * ratio - anchor.y;
	}, [rootRef, scale]);

	useReaderZoomKeyboard({
		docName: doc.name,
		onZoomIn: zoomIn,
		onZoomOut: zoomOut,
		onReset: reset,
	});
	useReaderPinch({ rootRef, scaleRef, zoomTo, canvasNavigation });
	const pannable = scale > fitScale + 0.001;
	useReaderDragPan({
		rootRef,
		enabled: pannable && !annotating,
		onPanningChange: setPanning,
	});

	return {
		scale,
		minimum,
		maximum,
		gutter,
		pannable,
		panning,
		zoomIn,
		zoomOut,
		reset,
	};
}

/** Workspace wheel zoom and trackpad pinch: Chromium and Firefox report pinch as a modified wheel,
 * Safari as gesture events. Both need a non-passive native listener.
 * Editing fields and forms retain native scrolling for ordinary wheel input. */
function useReaderPinch({
	rootRef,
	scaleRef,
	zoomTo,
	canvasNavigation,
}: {
	rootRef: RefObject<HTMLDivElement | null>;
	scaleRef: RefObject<number>;
	zoomTo: (
		next: number,
		anchor?: { clientX: number; clientY: number },
		immediatePersist?: boolean,
	) => void;
	canvasNavigation: boolean;
}) {
	useEffect(() => {
		const root = rootRef.current;
		if (!root) return;
		let gestureStart = 1;
		const onWheel = (event: WheelEvent) => {
			const modified = event.ctrlKey || event.metaKey;
			if (!modified && !canvasNavigation) return;
			if (
				!modified &&
				event.target instanceof Element &&
				event.target.closest(
					"input, textarea, select, form, .maket-json-forms, [contenteditable='true'], [role='listbox']",
				)
			)
				return;
			event.preventDefault();
			const units =
				event.deltaMode === 1
					? 16
					: event.deltaMode === 2
						? root.clientHeight
						: 1;
			const limit = modified ? READER_WHEEL_DELTA_LIMIT : 100;
			const delta = Math.max(-limit, Math.min(limit, event.deltaY * units));
			zoomTo(
				scaleRef.current *
					Math.exp(-delta * (modified ? READER_WHEEL_ZOOM_RATE : 0.002)),
				event,
				false,
			);
		};
		const onGestureStart = (event: Event) => {
			event.preventDefault();
			gestureStart = scaleRef.current;
		};
		const onGestureChange = (event: Event) => {
			event.preventDefault();
			const gesture = event as WebKitGestureEvent;
			zoomTo(gestureStart * gesture.scale, gesture, false);
		};

		let pinch: { distance: number; scale: number } | null = null;
		const touchGeometry = (event: TouchEvent) => {
			const [a, b] = Array.from(event.touches);
			return {
				distance: Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY),
				clientX: (a.clientX + b.clientX) / 2,
				clientY: (a.clientY + b.clientY) / 2,
			};
		};
		const onTouchStart = (event: TouchEvent) => {
			if (event.touches.length !== 2) return;
			const geometry = touchGeometry(event);
			pinch = { distance: geometry.distance, scale: scaleRef.current };
			event.preventDefault();
		};
		const onTouchMove = (event: TouchEvent) => {
			if (!pinch || event.touches.length !== 2) return;
			const geometry = touchGeometry(event);
			event.preventDefault();
			zoomTo(
				(pinch.scale * geometry.distance) / Math.max(1, pinch.distance),
				geometry,
				false,
			);
		};
		const onTouchEnd = () => {
			pinch = null;
		};
		root.addEventListener("touchstart", onTouchStart, { passive: false });
		root.addEventListener("touchmove", onTouchMove, { passive: false });
		root.addEventListener("touchend", onTouchEnd);
		root.addEventListener("touchcancel", onTouchEnd);
		root.addEventListener("wheel", onWheel, { passive: false });
		root.addEventListener("gesturestart", onGestureStart, { passive: false });
		root.addEventListener("gesturechange", onGestureChange, {
			passive: false,
		});
		return () => {
			root.removeEventListener("touchstart", onTouchStart);
			root.removeEventListener("touchmove", onTouchMove);
			root.removeEventListener("touchend", onTouchEnd);
			root.removeEventListener("touchcancel", onTouchEnd);
			root.removeEventListener("wheel", onWheel);
			root.removeEventListener("gesturestart", onGestureStart);
			root.removeEventListener("gesturechange", onGestureChange);
		};
	}, [canvasNavigation, rootRef, scaleRef, zoomTo]);
}

const READER_PAN_THRESHOLD = 4;
const READER_PAN_NO_SELECT_CLASS = "reader-panning";
const READER_PAN_EXCLUDED =
	"a[href], button, input, select, textarea, label, summary, [contenteditable='true'], [data-maket-bind], [role='button'], [role='group'], [role='listbox'], [data-reader-menu]";

/** Mouse drag pans a zoomed board. Touch keeps native scrolling. A drag never
 * starts on a link or a control, text selection is off on the documents while
 * it lasts, and the click ending a drag is swallowed so nothing under the
 * pointer is activated by it. */
function useReaderDragPan({
	rootRef,
	enabled,
	onPanningChange,
}: {
	rootRef: RefObject<HTMLDivElement | null>;
	enabled: boolean;
	onPanningChange: (panning: boolean) => void;
}) {
	useEffect(() => {
		const root = rootRef.current;
		if (!root || !enabled) return;
		let drag: {
			pointerId: number;
			x: number;
			y: number;
			left: number;
			top: number;
			moved: boolean;
		} | null = null;
		const setDocumentSelection = (enabled: boolean) => {
			for (const element of root.querySelectorAll("[data-doc]")) {
				element.classList.toggle(READER_PAN_NO_SELECT_CLASS, !enabled);
			}
		};
		const swallowClick = (event: MouseEvent) => {
			event.preventDefault();
			event.stopPropagation();
		};
		const onPointerDown = (event: PointerEvent) => {
			if (event.pointerType !== "mouse" || event.button !== 0) return;
			if (
				event.target instanceof Element &&
				event.target.closest(READER_PAN_EXCLUDED)
			) {
				return;
			}
			drag = {
				pointerId: event.pointerId,
				x: event.clientX,
				y: event.clientY,
				left: root.scrollLeft,
				top: root.scrollTop,
				moved: false,
			};
		};
		const onPointerMove = (event: PointerEvent) => {
			if (!drag || event.pointerId !== drag.pointerId) return;
			const dx = event.clientX - drag.x;
			const dy = event.clientY - drag.y;
			if (!drag.moved) {
				if (Math.hypot(dx, dy) < READER_PAN_THRESHOLD) return;
				drag.moved = true;
				root.setPointerCapture?.(event.pointerId);
				window.getSelection?.()?.removeAllRanges();
				setDocumentSelection(false);
				onPanningChange(true);
			}
			event.preventDefault();
			root.scrollLeft = drag.left - dx;
			root.scrollTop = drag.top - dy;
		};
		const onPointerEnd = (event: PointerEvent) => {
			if (!drag || event.pointerId !== drag.pointerId) return;
			const moved = drag.moved;
			drag = null;
			if (!moved) return;
			root.releasePointerCapture?.(event.pointerId);
			setDocumentSelection(true);
			onPanningChange(false);
			window.addEventListener("click", swallowClick, {
				capture: true,
				once: true,
			});
			window.setTimeout(
				() => window.removeEventListener("click", swallowClick, true),
				0,
			);
		};
		root.addEventListener("pointerdown", onPointerDown);
		root.addEventListener("pointermove", onPointerMove);
		root.addEventListener("pointerup", onPointerEnd);
		root.addEventListener("pointercancel", onPointerEnd);
		return () => {
			root.removeEventListener("pointerdown", onPointerDown);
			root.removeEventListener("pointermove", onPointerMove);
			root.removeEventListener("pointerup", onPointerEnd);
			root.removeEventListener("pointercancel", onPointerEnd);
			window.removeEventListener("click", swallowClick, true);
			setDocumentSelection(true);
			onPanningChange(false);
		};
	}, [enabled, onPanningChange, rootRef]);
}

function ReaderZoomControls({
	zoom,
	variant,
	position,
}: {
	zoom: Pick<
		ReaderBoard,
		"scale" | "minimum" | "maximum" | "zoomIn" | "zoomOut" | "reset"
	>;
	variant: "bar" | "minimal";
	position: "top" | "bottom";
}) {
	const t = useT();
	const { scale, minimum, maximum } = zoom;
	const percentage = Math.round(scale * 100);
	const placement =
		position === "top"
			? "top-[max(0.5rem,env(safe-area-inset-top))]"
			: "bottom-[max(0.5rem,env(safe-area-inset-bottom))]";
	const frame =
		variant === "minimal"
			? "h-9 gap-0 rounded-md border border-border/60 bg-panel/80 p-0.5 opacity-80 transition-opacity hover:opacity-100 focus-within:opacity-100"
			: "h-12 gap-0.5 rounded-lg border border-border/80 bg-panel/95 p-1 shadow-[0_10px_30px_rgba(0,0,0,0.12)] backdrop-blur-lg";
	const buttonSize = variant === "minimal" ? "size-8!" : "";
	return (
		<div
			role="group"
			aria-label={t("reader_zoom")}
			data-reader-zoom-controls={variant}
			className={`fixed right-[max(0.5rem,env(safe-area-inset-right))] z-[var(--z-bar)] flex items-center ${frame} ${placement}`}
		>
			<ReaderButton
				label={t("zoom_out")}
				disabled={scale <= minimum}
				onClick={zoom.zoomOut}
				className={`flex ${buttonSize}`}
			>
				<Minus size={variant === "minimal" ? 14 : 16} aria-hidden="true" />
			</ReaderButton>
			<Tooltip>
				<button
					type="button"
					title={t("fit")}
					aria-label={`${t("fit")} — ${percentage}%`}
					onClick={zoom.reset}
					className={`${variant === "minimal" ? "h-8 min-w-11 px-1" : "h-9 min-w-14 px-2"} rounded-md text-xs font-semibold tabular-nums text-text-2 transition-colors hover:bg-input hover:text-text-1 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent/40`}
				>
					{percentage}%
				</button>
			</Tooltip>
			<ReaderButton
				label={t("zoom_in")}
				disabled={scale >= maximum}
				onClick={zoom.zoomIn}
				className={`flex ${buttonSize}`}
			>
				<Plus size={variant === "minimal" ? 14 : 16} aria-hidden="true" />
			</ReaderButton>
		</div>
	);
}

function ReaderBar({ model }: { model: ReaderBarModel }) {
	const t = useT();
	const doc = useStore((state) => state.docs.get(model.docName));
	const documentNames = model.documents.map((document) => document.name);
	const documentIndex = documentNames.indexOf(model.docName);
	return (
		<nav
			aria-label={t("reader_navigation")}
			data-reader-navigation
			className={`fixed left-1/2 z-[var(--z-bar)] flex h-12 w-[calc(100%-1rem)] max-w-max -translate-x-1/2 items-center gap-0.5 rounded-lg border border-border/80 bg-panel/95 p-1 shadow-[0_10px_30px_rgba(0,0,0,0.12)] backdrop-blur-lg sm:w-auto ${model.position === "top" ? "top-[max(0.5rem,env(safe-area-inset-top))]" : "bottom-[max(0.5rem,env(safe-area-inset-bottom))]"}`}
		>
			<ReaderButton
				label={t("previous_document")}
				disabled={documentIndex <= 0}
				className="hidden sm:flex"
				onClick={() =>
					model.onDocumentChange(
						documentNames[documentIndex - 1] ?? model.docName,
					)
				}
			>
				<ChevronLeft size={17} aria-hidden="true" />
			</ReaderButton>
			<ReaderDocumentPicker
				documents={model.documents}
				docName={model.docName}
				position={model.position}
				onDocumentChange={model.onDocumentChange}
				className="reader-bar-document min-w-0 flex-1 sm:w-[clamp(13rem,28vw,19rem)] sm:flex-none"
			/>
			<ReaderButton
				label={t("next_document")}
				disabled={
					documentIndex < 0 || documentIndex >= documentNames.length - 1
				}
				onClick={() =>
					model.onDocumentChange(
						documentNames[documentIndex + 1] ?? model.docName,
					)
				}
				className="hidden sm:flex"
			>
				<ChevronRight size={17} aria-hidden="true" />
			</ReaderButton>
			<div className="mx-0.5 h-6 w-px shrink-0 bg-border" />
			<ReaderPageControls
				pageIndex={model.pageIndex}
				pageTotal={model.pageTotal}
				pageLabel={model.pageLabel}
				onPageChange={model.onPageChange}
			/>
			<div className="mx-0.5 hidden h-6 w-px shrink-0 bg-border sm:block" />
			{doc && <AnnotationToggle doc={doc} />}
			<DocumentOutputButtons docName={model.docName} surface="reader" />
			<ReaderButton
				label={t("close_reader")}
				onClick={model.onExit}
				className="reader-bar-exit flex"
			>
				<X size={17} strokeWidth={1.8} aria-hidden="true" />
			</ReaderButton>
		</nav>
	);
}

export function ReaderDocumentPicker({
	documents,
	docName,
	position,
	onDocumentChange,
	documentActions,
	className = "",
	title,
	variant = "reader",
}: {
	documents: DocumentPickerItem[];
	docName: string;
	position: "top" | "bottom";
	onDocumentChange: (name: string) => void;
	documentActions?: {
		close: (name: string) => void;
		pin?: (name: string, pinned: boolean) => void;
		closeOthers: () => void;
		closeAll: () => void;
	};
	className?: string;
	title?: string;
	variant?: "reader" | "header";
}) {
	const t = useT();
	const documentNames = documents.map((document) => document.name);
	const model = useReaderDocumentPicker({
		documentNames,
		docName,
		onDocumentChange,
	});
	return (
		<div
			ref={model.rootRef}
			data-reader-document-picker
			className={`relative ${className}`}
			onBlur={model.closeOnBlur}
			onKeyDown={(event) => {
				if (event.code === "Space") event.stopPropagation();
				if (event.key === "Escape" && !event.defaultPrevented)
					model.onOptionKeyDown(event, model.activeIndex);
			}}
		>
			<button
				ref={model.triggerRef}
				type="button"
				title={title}
				aria-label={t("reader_document")}
				aria-haspopup="listbox"
				aria-expanded={model.open}
				aria-controls={model.open ? model.listboxId : undefined}
				onClick={model.toggle}
				onKeyDown={model.onTriggerKeyDown}
				className={
					variant === "header"
						? "group flex h-6 max-w-full min-w-0 items-center gap-1 rounded-sm text-left text-base font-semibold text-text-1 outline-hidden transition-colors duration-100 hover:text-accent focus-visible:ring-2 focus-visible:ring-accent/30"
						: "group flex h-9 w-full min-w-0 items-center gap-2.5 rounded-md border border-transparent bg-input/70 px-3 text-left text-sm font-semibold text-text-1 outline-hidden transition-[background-color,border-color,box-shadow] duration-150 hover:border-border hover:bg-input focus-visible:border-accent/40 focus-visible:ring-2 focus-visible:ring-accent/30"
				}
			>
				<span className="min-w-0 flex-1 truncate">{docName}</span>
				<ChevronDown
					size={variant === "header" ? 14 : 16}
					strokeWidth={2}
					aria-hidden="true"
					className={`shrink-0 text-text-3 transition-transform duration-150 group-hover:text-text-2 ${model.open ? "rotate-180" : ""}`}
				/>
			</button>
			{model.open && (
				<ReaderDocumentList
					model={model}
					documents={documents}
					docName={docName}
					position={position}
					label={t("reader_document")}
					variant={variant}
					onCloseDocument={documentActions?.close}
					onPinDocument={documentActions?.pin}
					onCloseOthers={documentActions?.closeOthers}
					onCloseAll={documentActions?.closeAll}
				/>
			)}
		</div>
	);
}

export interface DocumentPickerItem {
	name: string;
	category: string;
	/** Pinned items lead the list under their own group label. */
	pinned?: boolean;
	/** Managed Workspace documents cannot use the free-document pin command. */
	canPin?: boolean;
}

interface ReaderDocumentPickerModel {
	open: boolean;
	activeIndex: number;
	listboxId: string;
	rootRef: RefObject<HTMLDivElement | null>;
	triggerRef: RefObject<HTMLButtonElement | null>;
	optionRefs: RefObject<Array<HTMLButtonElement | null>>;
	toggle: () => void;
	closeOnBlur: (event: ReactFocusEvent<HTMLDivElement>) => void;
	onTriggerKeyDown: (event: ReactKeyboardEvent) => void;
	onOptionKeyDown: (event: ReactKeyboardEvent, index: number) => void;
	choose: (name: string) => void;
}

function useReaderDocumentPicker({
	documentNames,
	docName,
	onDocumentChange,
}: {
	documentNames: string[];
	docName: string;
	onDocumentChange: (name: string) => void;
}): ReaderDocumentPickerModel {
	const [open, setOpen] = useMobileHistoryState("reader:document-menu", false);
	const rootRef = useRef<HTMLDivElement>(null);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
	const typeaheadRef = useRef<{ query: string; timer: number | null }>({
		query: "",
		timer: null,
	});
	const listboxId = useId();
	const selectedIndex = Math.max(0, documentNames.indexOf(docName));
	const [activeIndex, setActiveIndex] = useState(selectedIndex);

	useEffect(() => setOpen(false), [docName]);
	useEffect(() => {
		if (open) return;
		const state = typeaheadRef.current;
		state.query = "";
		if (state.timer !== null) window.clearTimeout(state.timer);
		state.timer = null;
	}, [open]);
	useEffect(
		() => () => {
			if (typeaheadRef.current.timer !== null) {
				window.clearTimeout(typeaheadRef.current.timer);
			}
		},
		[],
	);
	useEffect(() => {
		if (!open) return;
		const closeOutside = (event: PointerEvent) => {
			if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
		};
		document.addEventListener("pointerdown", closeOutside);
		return () => document.removeEventListener("pointerdown", closeOutside);
	}, [open]);
	useEffect(() => {
		if (!open) return;
		setActiveIndex(selectedIndex);
		optionRefs.current[selectedIndex]?.focus();
	}, [open, selectedIndex]);

	const closeAndFocus = () => {
		setOpen(false);
		requestAnimationFrame(() => triggerRef.current?.focus());
	};
	const choose = (name: string) => {
		onDocumentChange(name);
		closeAndFocus();
	};
	const moveFocus = (index: number) => {
		const bounded = Math.max(0, Math.min(documentNames.length - 1, index));
		setActiveIndex(bounded);
		optionRefs.current[bounded]?.focus();
	};
	const typeahead = (event: ReactKeyboardEvent, fromIndex: number) => {
		if (
			documentNames.length === 0 ||
			event.key.length !== 1 ||
			event.altKey ||
			event.ctrlKey ||
			event.metaKey
		) {
			return false;
		}
		const state = typeaheadRef.current;
		state.query += event.key.toLocaleLowerCase();
		if (state.timer !== null) window.clearTimeout(state.timer);
		state.timer = window.setTimeout(() => {
			state.query = "";
			state.timer = null;
		}, 500);
		const orderedIndexes = documentNames.map(
			(_, offset) => (fromIndex + offset + 1) % documentNames.length,
		);
		const match = orderedIndexes.find((index) =>
			documentNames[index]?.toLocaleLowerCase().startsWith(state.query),
		);
		if (match === undefined) return true;
		event.preventDefault();
		setOpen(true);
		setActiveIndex(match);
		if (open) optionRefs.current[match]?.focus();
		else requestAnimationFrame(() => optionRefs.current[match]?.focus());
		return true;
	};
	return {
		open,
		activeIndex,
		listboxId,
		rootRef,
		triggerRef,
		optionRefs,
		toggle: () => setOpen((value) => !value),
		closeOnBlur: (event) => {
			if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
		},
		onTriggerKeyDown: (event) => {
			if (event.key === "Tab") {
				setOpen(false);
				return;
			}
			if (typeahead(event, selectedIndex)) return;
			if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
			event.preventDefault();
			setOpen(true);
		},
		onOptionKeyDown: (event, index) => {
			if (typeahead(event, index)) return;
			if (event.key === "ArrowDown") moveFocus(index + 1);
			else if (event.key === "ArrowUp") moveFocus(index - 1);
			else if (event.key === "Home") moveFocus(0);
			else if (event.key === "End") moveFocus(documentNames.length - 1);
			else if (event.key === "Escape") closeAndFocus();
			else if (event.key === "Tab") {
				setOpen(false);
				return;
			} else return;
			event.preventDefault();
		},
		choose,
	};
}

interface ReaderDocumentListProps {
	model: ReaderDocumentPickerModel;
	documents: DocumentPickerItem[];
	docName: string;
	position: "top" | "bottom";
	label: string;
	variant: "reader" | "header";
	onCloseDocument?: (name: string) => void;
	onPinDocument?: (name: string, pinned: boolean) => void;
	onCloseOthers?: () => void;
	onCloseAll?: () => void;
}

function ReaderDocumentList(props: ReaderDocumentListProps) {
	const {
		model,
		documents,
		docName,
		position,
		label,
		variant,
		onCloseDocument,
		onPinDocument,
		onCloseOthers,
		onCloseAll,
	} = props;
	const t = useT();
	const [mobileFrame, setMobileFrame] = useState<{
		top: number;
		left: number;
		width: number;
		height: number;
	} | null>(null);
	useLayoutEffect(() => {
		const viewport = window.visualViewport;
		const place = () => {
			const width = viewport?.width ?? window.innerWidth;
			if (width >= 768) {
				setMobileFrame(null);
				return;
			}
			const height = viewport?.height ?? window.innerHeight;
			const offsetTop = viewport?.offsetTop ?? 0;
			const top = Math.max(
				offsetTop + 8,
				Math.min(
					(model.triggerRef.current?.getBoundingClientRect().bottom ?? 0) + 8,
					offsetTop + height - 100,
				),
			);
			setMobileFrame({
				top,
				left: (viewport?.offsetLeft ?? 0) + 8,
				width: width - 16,
				height: offsetTop + height - top - 8,
			});
		};
		place();
		window.addEventListener("resize", place, { passive: true });
		viewport?.addEventListener("resize", place, { passive: true });
		viewport?.addEventListener("scroll", place, { passive: true });
		return () => {
			window.removeEventListener("resize", place);
			viewport?.removeEventListener("resize", place);
			viewport?.removeEventListener("scroll", place);
		};
	}, [model.triggerRef]);
	const menu = (
		<div
			data-reader-menu
			data-mobile-ui={mobileFrame !== null || undefined}
			className={`absolute left-0 z-[var(--z-popover)] min-w-full w-[min(22rem,calc(100%-1rem))] overflow-hidden border border-border bg-panel shadow-[0_18px_56px_rgba(0,0,0,0.2)] ${
				variant === "header" ? "rounded-lg p-1" : "rounded-xl p-1.5"
			} ${
				position === "top"
					? variant === "header"
						? "top-full mt-2"
						: "top-full mt-2"
					: "bottom-full mb-2"
			}`}
			style={{
				animation: "popoverIn 140ms cubic-bezier(0.16, 1, 0.3, 1)",
				...(mobileFrame === null
					? {}
					: {
							position: "fixed",
							left: mobileFrame.left,
							right: "auto",
							top: mobileFrame.top,
							bottom: "auto",
							width: mobileFrame.width,
							minWidth: 0,
							maxHeight: mobileFrame.height,
							overflowY: "auto",
							margin: 0,
						}),
			}}
		>
			<div className="flex items-center justify-between gap-4 border-b border-border px-2.5 py-2">
				<span className="text-sm font-semibold text-text-1">
					{t("open_documents_title")}
				</span>
				<div className="flex shrink-0 items-center gap-2">
					<span className="text-xs text-text-3">
						{t("open_documents_summary", { count: documents.length })}
					</span>
					{(onCloseOthers || onCloseAll) && (
						<div className="flex items-center gap-0.5">
							{onCloseOthers && (
								<DocumentListCommand
									label={t("close_other_documents")}
									disabled={documents.every(
										(document) => document.name === docName,
									)}
									onClick={onCloseOthers}
								>
									<CopyX size={14} strokeWidth={1.75} aria-hidden="true" />
								</DocumentListCommand>
							)}
							{onCloseAll && (
								<DocumentListCommand
									label={t("close_all_documents")}
									onClick={onCloseAll}
								>
									<ListX size={14} strokeWidth={1.75} aria-hidden="true" />
								</DocumentListCommand>
							)}
						</div>
					)}
				</div>
			</div>
			<div
				id={model.listboxId}
				role="listbox"
				aria-label={label}
				className="max-h-72 overflow-y-auto py-1"
			>
				{documentGroups(documents, t, variant === "reader").map((group) => {
					const options = group.items.map(({ document, index }) => (
						<ReaderDocumentOption
							key={document.name}
							model={model}
							document={document}
							index={index}
							selected={document.name === docName}
							onCloseDocument={onCloseDocument}
							onPinDocument={onPinDocument}
						/>
					));
					if (!group.label) return options;
					return (
						<div
							key={group.key}
							role="group"
							aria-label={group.label}
							data-reader-document-group={group.key}
						>
							<div
								aria-hidden
								className="flex items-center gap-1.5 px-2.5 pt-1.5 pb-1 text-2xs font-semibold uppercase tracking-wide text-text-3"
							>
								{group.key === "pinned" && (
									<Pin size={11} className="fill-current text-accent" />
								)}
								{group.label}
							</div>
							{options}
						</div>
					);
				})}
			</div>
		</div>
	);
	return mobileFrame ? createPortal(menu, document.body) : menu;
}

function DocumentListCommand({
	label,
	disabled = false,
	onClick,
	children,
}: {
	label: string;
	disabled?: boolean;
	onClick: () => void;
	children: ReactNode;
}) {
	return (
		<button
			type="button"
			aria-label={label}
			title={label}
			disabled={disabled}
			onClick={onClick}
			className="flex h-6 w-6 items-center justify-center rounded-sm text-text-3 transition-colors hover:bg-black/[0.05] hover:text-text-1 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent/30 disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-text-3"
		>
			{children}
		</button>
	);
}

function documentGroups(
	documents: DocumentPickerItem[],
	t: ReturnType<typeof useT>,
	groupPinned = true,
): Array<{
	key: string;
	label?: string;
	items: Array<{ document: DocumentPickerItem; index: number }>;
}> {
	const indexed = documents.map((document, index) => ({ document, index }));
	if (!groupPinned) return [{ key: "documents", items: indexed }];
	const pinned = indexed.filter(({ document }) => document.pinned);
	if (pinned.length === 0) return [{ key: "documents", items: indexed }];
	const others = indexed.filter(({ document }) => !document.pinned);
	return [
		{ key: "pinned", label: t("pinned_documents"), items: pinned },
		...(others.length > 0
			? [
					{
						key: "documents",
						label: t("open_documents_title"),
						items: others,
					},
				]
			: []),
	];
}

function ReaderDocumentOption({
	model,
	document,
	index,
	selected,
	onCloseDocument,
	onPinDocument,
}: {
	model: ReaderDocumentPickerModel;
	document: DocumentPickerItem;
	index: number;
	selected: boolean;
	onCloseDocument?: (name: string) => void;
	onPinDocument?: (name: string, pinned: boolean) => void;
}) {
	const t = useT();
	const { name, category } = document;
	const pinAction = document.canPin ? onPinDocument : undefined;
	const categoryId = `${model.listboxId}-category-${index}`;
	return (
		<div key={name} className="group/document relative">
			<button
				ref={(element) => {
					model.optionRefs.current[index] = element;
				}}
				type="button"
				role="option"
				aria-selected={selected}
				aria-label={name}
				aria-describedby={categoryId}
				tabIndex={index === model.activeIndex ? 0 : -1}
				onClick={() => model.choose(name)}
				onKeyDown={(event) => {
					if (event.key === "Tab" && (pinAction || onCloseDocument)) return;
					model.onOptionKeyDown(event, index);
				}}
				className={`relative flex min-h-12 w-full items-center gap-3 rounded-md px-2.5 py-1.5 text-left outline-hidden transition-colors ${pinAction && onCloseDocument ? "pr-18" : pinAction || onCloseDocument ? "pr-10" : ""} ${selected ? "bg-accent-soft text-text-1" : "text-text-2 hover:bg-input focus-visible:bg-input focus-visible:text-text-1"}`}
			>
				{selected && (
					<span className="absolute inset-y-2 left-0 w-0.5 rounded-r bg-accent" />
				)}
				<span className="min-w-0 flex-1">
					<span className="block truncate text-sm font-semibold text-text-1">
						{name}
					</span>
					<span
						id={categoryId}
						className="mt-0.5 block truncate text-xs text-text-3"
					>
						{documentCategoryLabel(category)}
					</span>
				</span>
				{selected && !onCloseDocument && !pinAction && (
					<Check
						size={16}
						className="shrink-0 text-accent"
						aria-hidden="true"
					/>
				)}
			</button>
			{pinAction && (
				<button
					type="button"
					data-open-document-pin={name}
					onClick={() => pinAction(name, !document.pinned)}
					aria-label={t("pin_document", { name })}
					aria-pressed={Boolean(document.pinned)}
					title={t(document.pinned ? "unpin_document" : "pin_document", {
						name,
					})}
					className={`absolute ${onCloseDocument ? "right-9" : "right-1.5"} top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-sm transition-colors hover:bg-black/[0.05] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent/30 ${document.pinned ? "text-accent" : "text-text-3 hover:text-text-1"}`}
				>
					<Pin
						size={14}
						strokeWidth={1.75}
						className={document.pinned ? "fill-current" : ""}
						aria-hidden
					/>
				</button>
			)}
			{onCloseDocument && (
				<button
					type="button"
					data-open-document-close={name}
					onClick={() => onCloseDocument(name)}
					aria-label={t("close_document", { name })}
					title={t("close_document", { name })}
					className="absolute right-1.5 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-sm text-text-3 opacity-70 transition-colors hover:bg-black/[0.05] hover:text-text-1 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-accent/30 group-hover/document:opacity-100"
				>
					<X size={14} strokeWidth={1.75} aria-hidden="true" />
				</button>
			)}
		</div>
	);
}

function documentCategoryLabel(category: string): string {
	return ["Maket", ...category.split("/").filter(Boolean)].join(" / ");
}

export function ReaderPageControls({
	pageIndex,
	pageTotal,
	pageLabel,
	onPageChange,
}: {
	pageIndex: number;
	pageTotal: number;
	pageLabel: string;
	onPageChange: (pageIndex: number) => void;
}) {
	const t = useT();
	const current = pageTotal === 0 ? 0 : Math.min(pageIndex + 1, pageTotal);
	return (
		<div className="flex shrink-0 items-center rounded-md bg-input/55 p-0.5">
			<ReaderButton
				label={`${t("previous_page")} — ${pageLabel}`}
				disabled={pageIndex <= 0 || pageTotal === 0}
				onClick={() => onPageChange(pageIndex - 1)}
			>
				<ChevronLeft size={16} aria-hidden="true" />
			</ReaderButton>
			<span
				role="status"
				className="min-w-12 text-center text-xs font-semibold tabular-nums text-text-2"
				aria-live="polite"
			>
				<span className="sr-only">{pageLabel}, </span>
				{current}/{pageTotal}
			</span>
			<ReaderButton
				label={`${t("next_page")} — ${pageLabel}`}
				disabled={pageTotal === 0 || pageIndex >= pageTotal - 1}
				onClick={() => onPageChange(pageIndex + 1)}
			>
				<ChevronRight size={16} aria-hidden="true" />
			</ReaderButton>
		</div>
	);
}

export function readerPageName(
	doc: Document,
	view: PageView | undefined,
	logicalIndex: number,
	emptyLabel: string,
): string {
	if (!view) return emptyLabel;
	return (
		view.generatedLabel ??
		doc.pages[view.pageIndex]?.name ??
		`${logicalIndex + 1}`
	);
}

function ReaderButton({
	label,
	disabled = false,
	onClick,
	children,
	className = "",
}: {
	label: string;
	disabled?: boolean;
	onClick: () => void;
	children: ReactNode;
	className?: string;
}) {
	return (
		<Tooltip>
			<button
				type="button"
				title={label}
				aria-label={label}
				disabled={disabled}
				onClick={onClick}
				className={`${READER_ICON_BUTTON_CLASS} ${className || "flex"}`}
			>
				{children}
			</button>
		</Tooltip>
	);
}

function useVisiblePage({
	doc,
	rootRef,
	onVisiblePage,
}: {
	doc: Document;
	rootRef: RefObject<HTMLDivElement | null>;
	onVisiblePage?: (logicalIndex: number, sourcePageIndex: number) => void;
}) {
	useEffect(() => {
		const root = rootRef.current;
		if (!root || !onVisiblePage || typeof IntersectionObserver === "undefined")
			return;
		const pages = readingPageElements(root, doc.name);
		const ratios = new Map<Element, number>();
		const observer = new IntersectionObserver(
			(entries) => {
				for (const entry of entries) {
					ratios.set(
						entry.target,
						entry.isIntersecting ? entry.intersectionRatio : 0,
					);
				}
				const visible = [...ratios.entries()].toSorted(
					(a, b) => b[1] - a[1],
				)[0];
				if (!visible || visible[1] <= 0) return;
				const element = visible[0] as HTMLElement;
				const logicalIndex = Number(element.dataset.readerPageIndex);
				const sourcePageIndex = Number(element.dataset.pageView);
				if (
					Number.isInteger(logicalIndex) &&
					Number.isInteger(sourcePageIndex)
				) {
					onVisiblePage(logicalIndex, sourcePageIndex);
				}
			},
			{ root, threshold: [0.15, 0.35, 0.55, 0.75] },
		);
		for (const page of pages) observer.observe(page);
		return () => observer.disconnect();
	}, [doc.name, onVisiblePage, rootRef]);
}

export function useReadingKeyboard({
	pageCount,
	pageIndex,
	onPageChange,
	onExit,
}: {
	pageCount: number;
	pageIndex: number;
	onPageChange: (pageIndex: number) => void;
	onExit?: () => void;
}) {
	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			if (readingShortcutBlocked(event.target)) return;
			let nextPage: number | null = null;
			switch (event.key) {
				case "PageUp":
				case "ArrowUp":
				case "ArrowLeft":
					if (pageCount === 0) return;
					nextPage = Math.max(0, pageIndex - 1);
					break;
				case "PageDown":
				case "ArrowDown":
				case "ArrowRight":
					if (pageCount === 0) return;
					nextPage = Math.min(pageCount - 1, pageIndex + 1);
					break;
				case "Home":
					if (pageCount === 0) return;
					nextPage = 0;
					break;
				case "End":
					if (pageCount === 0) return;
					nextPage = Math.max(0, pageCount - 1);
					break;
				case "Escape":
					if (!onExit) return;
					event.preventDefault();
					onExit();
					return;
				default:
					return;
			}
			event.preventDefault();
			onPageChange(nextPage);
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [onExit, onPageChange, pageCount, pageIndex]);
}

function useReaderZoomKeyboard({
	docName,
	onZoomIn,
	onZoomOut,
	onReset,
}: {
	docName: string;
	onZoomIn: () => void;
	onZoomOut: () => void;
	onReset: () => void;
}) {
	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.ctrlKey || event.metaKey || event.altKey) return;
			if (readingShortcutBlocked(event.target)) return;
			if (
				document.querySelectorAll("[data-reading-workspace]").length > 1 &&
				useStore.getState().focusedDocName !== docName
			)
				return;
			if (event.key === "+" || event.key === "=") onZoomIn();
			else if (event.key === "-") onZoomOut();
			else if (event.key === "0") onReset();
			else return;
			event.preventDefault();
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [docName, onReset, onZoomIn, onZoomOut]);
}

export function readingShortcutBlocked(target: EventTarget | null): boolean {
	return (
		target instanceof Element &&
		Boolean(
			target.closest(
				"input, textarea, select, button, a, [contenteditable='true'], [role='dialog'], [role='listbox']",
			),
		)
	);
}

function readingPageElements(root: ParentNode, docName: string): HTMLElement[] {
	return [
		...root.querySelectorAll<HTMLElement>(
			"[data-doc] [data-reader-page-index]",
		),
	].filter(
		(element) =>
			element.closest<HTMLElement>("[data-doc]")?.dataset.doc === docName,
	);
}

export function scrollToReadingPage(
	docName: string,
	logicalPageIndex: number,
	behavior: ScrollBehavior = "smooth",
): void {
	const root = [
		...document.querySelectorAll<HTMLElement>("[data-reading-workspace]"),
	].find((surface) => readingPageElements(surface, docName).length > 0);
	const page = root
		? readingPageElements(root, docName).find(
				(element) =>
					Number(element.dataset.readerPageIndex) === logicalPageIndex,
			)
		: undefined;
	if (page && typeof page.scrollIntoView === "function") {
		page.scrollIntoView({ behavior, block: "start" });
	}
}

export function fitReadingDocument(docName: string): void {
	window.dispatchEvent(
		new CustomEvent("maket:reader-fit", { detail: docName }),
	);
}

export function preferredScroll(behavior: ScrollBehavior): ScrollBehavior {
	if (behavior !== "smooth") return behavior;
	return window.matchMedia("(prefers-reduced-motion: reduce)").matches
		? "auto"
		: "smooth";
}
