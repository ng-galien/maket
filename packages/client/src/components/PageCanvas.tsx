import {
	type Collection,
	fitBoundTextareaHeight,
	hasJsonFormSlot,
	markCollectionPlaceholders,
	PAGE_ROOT_ID,
	type PlacedBox,
	parseDeclaredStateValue,
	placedCompositionFormat,
	readJsonPointer,
	stateActionValueAttribute,
} from "@maket/shared";
import { MessageCircle } from "lucide-react";
import {
	forwardRef,
	memo,
	useCallback,
	useEffect,
	useImperativeHandle,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { createPortal, flushSync } from "react-dom";
import { translate, useT } from "../i18n/useT";
import {
	type AnnotationTarget,
	pendingAnnotationTargets,
	renderedElementBox,
} from "../lib/annotationMarkers";
import { prefixDocumentAssetUrls } from "../lib/browserBasePath";
import {
	citedSchemasIn,
	collectionValidator,
} from "../lib/collectionValidator";
import { morphHtml } from "../lib/morph-html";
import type { Document } from "../store/types";
import {
	hasPendingStatePatchForDocument,
	statePatchKey,
	useStore,
} from "../store/useStore";
import {
	sendPlacedElementBox,
	sendRemovePlacedElement,
	sendStateValuePatch,
	sendTextEdit,
} from "../store/ws";
import { scopePageStyles } from "../viewer/scope-page-styles";
import { ComposerSelection } from "./ComposerSelection";
import { HandComposePanel } from "./HandComposePanel";
import {
	applyPlacedBox,
	millimetresPerPixel,
	movedBox,
	placedBoxOf,
	placedElementAt,
	RESIZE_HANDLES,
	type ResizeHandle,
	resizedBox,
} from "./handEditing";
import {
	dispatchPageLink,
	followCanvasPageLink,
	followsPageLinkWhileAuthoring,
	pageLinkTarget,
} from "./page-link-navigation";
import {
	type PresentationPolicy,
	presentationPolicy,
} from "./presentation-policy";
import {
	findStateEnumAnchor,
	StateEnumSelect,
	type StateEnumSelectState,
} from "./StateEnumSelect";
import { useHandPlacement } from "./useHandPlacement";

export function parseCSSVars(css: string): Record<string, string> {
	const vars: Record<string, string> = {};
	for (const match of css.matchAll(/(--[\w-]+)\s*:\s*([^;]+)/g)) {
		vars[match[1]] = match[2].trim();
	}
	return vars;
}

const NON_EDITABLE_TAGS = new Set(["img", "video", "canvas", "svg", "iframe"]);

function isTerminalStateValue(
	value: unknown,
): value is string | number | boolean | null {
	return (
		value === null ||
		typeof value === "string" ||
		typeof value === "number" ||
		typeof value === "boolean"
	);
}

export function isTextEditable(el: HTMLElement): boolean {
	if (NON_EDITABLE_TAGS.has(el.tagName.toLowerCase())) return false;
	if (el.dataset.noedit !== undefined) return false;
	const hasDirectText = [...el.childNodes].some(
		(n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim(),
	);
	const hasNonIdChildren = [...el.children].some(
		(c) => !(c as HTMLElement).dataset?.id,
	);
	if (!hasDirectText && !hasNonIdChildren && el.children.length > 0)
		return false;
	return true;
}

function collectionPreviewHtml(
	rawHtml: string,
	binding: { name: string } | undefined,
	collection: Collection | null,
	preview: CollectionPagePreview | undefined,
	showTemplateMarkers: boolean,
	collections: readonly Collection[],
): { html: string; error: string | null } {
	if (!binding) return { html: rawHtml, error: null };
	if (!collection) {
		return {
			html: showTemplateMarkers
				? markedTemplateHtml(rawHtml, null).html
				: rawHtml,
			error: translate("msg_collection_not_found", {
				name: binding.name ?? "",
			}),
		};
	}
	if (preview?.mode === "rendered" && collection) {
		const member = collection.members.find(
			(candidate) => candidate.id === preview.memberId,
		);
		if (member) {
			try {
				return {
					html: collectionValidator.resolveCollectionText(
						rawHtml,
						collection,
						{
							member,
							memberNumber: preview.memberNumber,
							memberTotal: preview.memberTotal,
							pageNumber: preview.pageNumber,
							pageTotal: preview.pageTotal,
						},
						citedSchemasIn(collections, collection.schema),
					),
					error: null,
				};
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return {
					html: markedTemplateHtml(rawHtml, collection).html,
					error: message,
				};
			}
		}
	}
	return showTemplateMarkers
		? markedTemplateHtml(rawHtml, collection)
		: { html: rawHtml, error: null };
}

/** Mark placeholders for template display. A template Mustache cannot parse
 * is surfaced as an error instead of silently losing its markers. */
function markedTemplateHtml(
	rawHtml: string,
	collection: Collection | null,
): { html: string; error: string | null } {
	try {
		return {
			html: markCollectionPlaceholders(rawHtml, collection ?? undefined),
			error: null,
		};
	} catch (error) {
		return {
			html: rawHtml,
			error: error instanceof Error ? error.message : String(error),
		};
	}
}

interface AnnotationMarkerBounds extends AnnotationTarget {
	key: string;
	left: number;
	top: number;
	width: number;
	height: number;
	inset: boolean;
}

/** Authored HTML is morphed in place so unchanged elements keep their
 * identity across re-renders and author CSS transitions apply. */
const AuthoredPageHtml = memo(
	forwardRef<HTMLDivElement, { html: string }>(function AuthoredPageHtml(
		{ html },
		ref,
	) {
		const contentRef = useRef<HTMLDivElement>(null);
		const scopedHtml = useMemo(() => scopePageStyles(html), [html]);
		useImperativeHandle(ref, () => contentRef.current as HTMLDivElement);
		useLayoutEffect(() => {
			if (contentRef.current) morphHtml(contentRef.current, scopedHtml);
		}, [scopedHtml]);
		return <div ref={contentRef} className="page-authored-content" />;
	}),
);

function sameAnnotationMarkers(
	current: AnnotationMarkerBounds[],
	next: AnnotationMarkerBounds[],
): boolean {
	return (
		current.length === next.length &&
		current.every((marker, index) => {
			const candidate = next[index];
			return (
				candidate !== undefined &&
				marker.key === candidate.key &&
				marker.elementId === candidate.elementId &&
				marker.note === candidate.note &&
				marker.deletion === candidate.deletion &&
				marker.left === candidate.left &&
				marker.top === candidate.top &&
				marker.width === candidate.width &&
				marker.height === candidate.height &&
				marker.inset === candidate.inset
			);
		})
	);
}

interface Props {
	doc: Document;
	pageIndex: number;
	charteCss: string;
	focused: boolean;
	collection?: Collection | null;
	preview?: CollectionPagePreview;
	policy?: PresentationPolicy;
	responsive?: boolean;
}

export interface CollectionPagePreview {
	mode: "template" | "rendered";
	memberId: string | null;
	memberNumber: number;
	memberTotal: number;
	pageNumber: number;
	pageTotal: number;
}

/** Toolbar position in screen (viewport) coordinates */
interface ToolbarState {
	id: string;
	kind: "text" | "image" | "frame" | "element";
	editable: boolean;
	/** The element is a placed element the person can move, resize, delete. */
	placed: boolean;
}

interface StateValueEditorState {
	pointer: string;
	type: "string" | "number" | "boolean" | "null";
	value: string | number | boolean | null;
	top: number;
	left: number;
}

export const PageCanvas = memo(function PageCanvas({
	doc,
	pageIndex,
	charteCss,
	focused,
	collection = null,
	preview,
	policy,
	responsive = false,
}: Props) {
	const t = useT();
	const pageRef = useRef<HTMLDivElement>(null);
	const contentRef = useRef<HTMLDivElement>(null);
	const editingRef = useRef<{
		id: string;
		originalHtml: string;
		originalNodes: Node[];
		target: HTMLElement;
	} | null>(null);
	const textCommitRef = useRef(new WeakMap<StateTextControl, string>());
	const page = doc.pages[pageIndex];
	const structuredCollection =
		doc.meta?.structuredWorkspace?.role === "collection";
	const stateBacked = doc.dataModel === "state";
	const stateView = useStore((s) => s.documentStates[doc.name]);
	const canvasStateMode = useStore(
		(s) => s.stateCanvasModes[doc.name] ?? "live",
	);
	const readOnly = useStore((s) => s.readOnly);
	const collections = useStore((s) => s.collections);
	const activePolicy =
		policy ??
		presentationPolicy({
			surface: "canvas",
			dataSource: readOnly ? "static" : "connected",
			access: doc.meta?.locked
				? "locked"
				: readOnly ||
						doc?.meta?.sourceReadOnly ||
						(doc.meta?.structuredWorkspace?.role === "item" &&
							doc.meta.structuredWorkspace.sourceReadOnly)
					? "read-only"
					: "writable",
		});
	const stateMode =
		activePolicy.stateRepresentation === "live" ? "live" : canvasStateMode;
	const statePatchPending = useStore((s) => s.statePatchPending);
	const statePatchErrors = useStore((s) => s.statePatchErrors);
	const stateDocumentPending = hasPendingStatePatchForDocument(
		statePatchPending,
		doc.name,
	);
	const liveState = stateBacked && stateMode === "live";
	const rawHtml =
		stateBacked && stateMode === "design"
			? (stateView?.templates[page?.id ?? ""] ?? page?.html ?? "")
			: (page?.html ?? "");
	const collectionRender = useMemo(() => {
		return collectionPreviewHtml(
			rawHtml,
			page?.collection,
			collection,
			preview,
			activePolicy.authoring,
			collections,
		);
	}, [
		activePolicy.authoring,
		collection,
		collections,
		page?.collection,
		preview,
		rawHtml,
	]);
	const html = useMemo(
		() =>
			prefixDocumentAssetUrls(
				collectionRender.html.replace(
					/src=["']\/assets\/(?!(?:thumb|preview|print)\/)([\w.\-()% ]+\.(jpe?g|png|webp))["']/gi,
					'src="/assets/preview/$1"',
				),
			),
		[collectionRender.html],
	);
	const { canvas } = doc;
	const pending = useStore((s) => s.pending);
	const isEditing = useStore((s) => s.editingElementId !== null);
	const canInteract =
		activePolicy.authoring &&
		!structuredCollection &&
		(!page?.jsonForms ||
			hasJsonFormSlot(stateView?.templates[page.id] ?? page.html)) &&
		(!stateBacked || stateMode === "design");
	const templateControlled = page?.provenance?.kind === "template";
	const canEditTemplate =
		canInteract && !templateControlled && preview?.mode !== "rendered";
	const focusedPageIndex = useStore((s) => s.focusedPageIndex);
	const flowContinuation = /data-maket-flow-page=["'](?:[2-9]|\d{2,})["']/.test(
		rawHtml,
	);
	const canCompose =
		canEditTemplate &&
		!flowContinuation &&
		!responsive &&
		activePolicy.surface === "canvas";
	const composerDocName = useStore((s) => s.composerDocName);
	const composing =
		composerDocName === doc.name && activePolicy.surface === "canvas";
	const canPlace =
		canCompose && composing && placedCompositionFormat(canvas.format ?? "");
	const showComposer = composing && focused && pageIndex === focusedPageIndex;
	const [composerHost, setComposerHost] = useState<HTMLElement | null>(null);
	useEffect(() => {
		setComposerHost(
			showComposer ? document.getElementById("hand-composer-host") : null,
		);
	}, [showComposer]);
	const composeReason = doc.meta?.locked
		? t("hand_locked")
		: !activePolicy.authoring
			? t("hand_read_only")
			: templateControlled
				? t("hand_template")
				: flowContinuation
					? t("hand_flow")
					: !canCompose
						? t("hand_unavailable")
						: undefined;
	const canPersistState =
		activePolicy.stateControls === "persist" && !structuredCollection;
	const canUseStateControls =
		activePolicy.stateControls !== "disabled" && !structuredCollection;
	const charteVars = useMemo(
		() => parseCSSVars(prefixDocumentAssetUrls(charteCss)),
		[charteCss],
	);
	const placeholderOptions = useMemo(
		() => [
			...(collection
				? Object.keys(collection.schema.properties ?? {}).map((key) => ({
						label: key,
						value: key,
					}))
				: []),
			{ label: "page.number", value: "page.number" },
			{ label: "page.total", value: "page.total" },
			...(collection
				? [
						{ label: "member.number", value: "member.number" },
						{ label: "member.total", value: "member.total" },
					]
				: []),
		],
		[collection],
	);

	const stableHtmlRef = useRef(html);
	if (!isEditing) stableHtmlRef.current = html;
	const renderHtml = isEditing ? stableHtmlRef.current : html;
	const annotationTargets = useMemo(
		() =>
			activePolicy.showPendingMarkers
				? pendingAnnotationTargets(pending, doc.name, pageIndex)
				: [],
		[activePolicy.showPendingMarkers, doc.name, pageIndex, pending],
	);
	const pageNoteCount = useMemo(
		() =>
			activePolicy.showPendingMarkers
				? pending.filter(
						(message) =>
							message.docName === doc.name &&
							!message.elementId &&
							message.type === "note" &&
							(message.pageIndex === pageIndex ||
								(message.pageIndex === undefined && pageIndex === 0)),
					).length
				: 0,
		[activePolicy.showPendingMarkers, doc.name, pageIndex, pending],
	);
	const [annotationMarkers, setAnnotationMarkers] = useState<
		AnnotationMarkerBounds[]
	>([]);
	const measureAnnotationMarkers = useCallback(() => {
		const pageElement = pageRef.current;
		const contentElement = contentRef.current;
		if (!pageElement || !contentElement || annotationTargets.length === 0) {
			setAnnotationMarkers((current) => (current.length === 0 ? current : []));
			return;
		}
		const pageRect = pageElement.getBoundingClientRect();
		const scaleX = pageRect.width
			? pageElement.offsetWidth / pageRect.width
			: 1;
		const scaleY = pageRect.height
			? pageElement.offsetHeight / pageRect.height
			: 1;
		const elements = [
			...contentElement.querySelectorAll<HTMLElement>("[data-id]"),
		];
		const edgeTolerance = 1;
		const next = annotationTargets.flatMap((annotation) =>
			elements
				.filter((element) => element.dataset.id === annotation.elementId)
				.flatMap((target, index) => {
					const rect = renderedElementBox(target);
					if (!rect) return [];
					return [
						{
							...annotation,
							key: `${annotation.elementId}:${index}`,
							left: (rect.left - pageRect.left) * scaleX,
							top: (rect.top - pageRect.top) * scaleY,
							width: rect.width * scaleX,
							height: rect.height * scaleY,
							inset:
								rect.left <= pageRect.left + edgeTolerance ||
								rect.top <= pageRect.top + edgeTolerance ||
								rect.right >= pageRect.right - edgeTolerance ||
								rect.bottom >= pageRect.bottom - edgeTolerance,
						},
					];
				}),
		);
		setAnnotationMarkers((current) =>
			sameAnnotationMarkers(current, next) ? current : next,
		);
	}, [annotationTargets]);

	useLayoutEffect(() => {
		if (annotationTargets.length === 0) {
			setAnnotationMarkers((current) => (current.length === 0 ? current : []));
			return;
		}
		const frame = requestAnimationFrame(measureAnnotationMarkers);
		const contentElement = contentRef.current;
		const resizeObserver =
			typeof ResizeObserver === "undefined"
				? null
				: new ResizeObserver(measureAnnotationMarkers);
		if (contentElement) {
			resizeObserver?.observe(contentElement);
			for (const target of contentElement.querySelectorAll<HTMLElement>(
				"[data-id]",
			)) {
				resizeObserver?.observe(target);
			}
			contentElement.addEventListener("load", measureAnnotationMarkers, true);
		}
		const mutationObserver =
			contentElement && typeof MutationObserver !== "undefined"
				? new MutationObserver(measureAnnotationMarkers)
				: null;
		mutationObserver?.observe(contentElement as Node, {
			attributes: true,
			childList: true,
			subtree: true,
			characterData: true,
		});
		window.addEventListener("resize", measureAnnotationMarkers);
		return () => {
			cancelAnimationFrame(frame);
			resizeObserver?.disconnect();
			mutationObserver?.disconnect();
			contentElement?.removeEventListener(
				"load",
				measureAnnotationMarkers,
				true,
			);
			window.removeEventListener("resize", measureAnnotationMarkers);
		};
	}, [annotationTargets.length, measureAnnotationMarkers, renderHtml]);

	useEffect(() => {
		if (!isEditing) return;
		stableHtmlRef.current = html;
		useStore.getState().setEditingElement(null);
	}, [rawHtml]);

	const [toolbar, setToolbar] = useState<ToolbarState | null>(null);
	const [stateEditor, setStateEditor] = useState<StateValueEditorState | null>(
		null,
	);
	const [localStateValues, setLocalStateValues] = useState<
		Record<string, string | number | boolean | null>
	>({});
	const [enumEditor, setEnumEditor] = useState<StateEnumSelectState | null>(
		null,
	);

	const dismissToolbar = useCallback(() => setToolbar(null), []);
	const suppressClickRef = useRef(false);
	const [placedBox, setPlacedBox] = useState<PlacedBox | null>(null);
	const selectedPlacedId = toolbar?.placed ? toolbar.id : null;

	useLayoutEffect(() => {
		if (!selectedPlacedId || !contentRef.current) {
			setPlacedBox(null);
			return;
		}
		const element = contentRef.current.querySelector<HTMLElement>(
			`[data-id="${CSS.escape(selectedPlacedId)}"]`,
		);
		setPlacedBox(element ? placedBoxOf(element) : null);
	}, [selectedPlacedId, renderHtml]);

	const runPlacedGesture = useCallback(
		(
			event: PointerEvent | React.PointerEvent,
			element: HTMLElement,
			next: (dx: number, dy: number) => PlacedBox,
		) => {
			const page = pageRef.current;
			const id = element.dataset.id;
			if (!page || !id) return;
			const perPixel = millimetresPerPixel(
				canvas.w,
				page.getBoundingClientRect().width,
			);
			const startX = event.clientX;
			const startY = event.clientY;
			let moved = false;
			let box: PlacedBox | null = null;
			const onMove = (move: PointerEvent) => {
				const travelX = move.clientX - startX;
				const travelY = move.clientY - startY;
				if (!moved && Math.hypot(travelX, travelY) < 3) return;
				moved = true;
				box = next(travelX * perPixel, travelY * perPixel);
				applyPlacedBox(element, box);
				if (id === selectedPlacedId) setPlacedBox(box);
			};
			const onUp = () => {
				window.removeEventListener("pointermove", onMove);
				window.removeEventListener("pointerup", onUp);
				window.removeEventListener("pointercancel", onUp);
				if (!moved || !box) return;
				suppressClickRef.current = true;
				sendPlacedElementBox(doc.name, pageIndex, id, box);
			};
			window.addEventListener("pointermove", onMove);
			window.addEventListener("pointerup", onUp);
			window.addEventListener("pointercancel", onUp);
		},
		[canvas.w, doc.name, pageIndex, selectedPlacedId],
	);

	useEffect(() => {
		const page = pageRef.current;
		if (!page || !focused || !canPlace) return;
		const onPointerDown = (event: PointerEvent) =>
			!page.hasAttribute("data-hand-placement") &&
			startPlacedMove(event, {
				content: editingRef.current ? null : contentRef.current,
				page: { w: canvas.w, h: canvas.h },
				run: runPlacedGesture,
			});
		const onDragStart = (event: DragEvent) => {
			if (
				contentRef.current &&
				placedElementAt(contentRef.current, event.target)
			)
				event.preventDefault();
		};
		page.addEventListener("pointerdown", onPointerDown);
		page.addEventListener("dragstart", onDragStart);
		return () => {
			page.removeEventListener("pointerdown", onPointerDown);
			page.removeEventListener("dragstart", onDragStart);
		};
	}, [canPlace, canvas.h, canvas.w, focused, runPlacedGesture]);

	const startResize = (event: React.PointerEvent, handle: ResizeHandle) => {
		if (event.button !== 0 || !selectedPlacedId || !contentRef.current) return;
		event.preventDefault();
		event.stopPropagation();
		const element = contentRef.current.querySelector<HTMLElement>(
			`[data-id="${CSS.escape(selectedPlacedId)}"]`,
		);
		const box = element ? placedBoxOf(element) : null;
		if (!element || !box) return;
		runPlacedGesture(event, element, (dx, dy) =>
			resizedBox(box, handle, dx, dy, { w: canvas.w, h: canvas.h }),
		);
	};

	useEffect(() => {
		if (!toolbar) return;
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") dismissToolbar();
		};
		const onClick = (e: MouseEvent) => {
			const t = e.target as HTMLElement;
			if (
				t.closest(
					"[data-composer-toggle], [data-composer-panel], [data-inspector-select-menu]",
				)
			)
				return;
			if (t.closest(".page-canvas")) return;
			dismissToolbar();
		};
		window.addEventListener("keydown", onKey);
		window.addEventListener("click", onClick, true);
		return () => {
			window.removeEventListener("keydown", onKey);
			window.removeEventListener("click", onClick, true);
		};
	}, [toolbar, dismissToolbar]);

	const startEdit = useCallback(
		(id: string, selectAll = false, point?: { x: number; y: number }) => {
			if (!pageRef.current || !canEditTemplate) return;

			const origTarget = pageRef.current.querySelector(
				`[data-id="${id}"]`,
			) as HTMLElement | null;
			if (!origTarget) return;
			const originalHtml = origTarget.innerHTML;
			const originalNodes = [...origTarget.childNodes].map((node) =>
				node.cloneNode(true),
			);

			setToolbar((current) =>
				current?.id === id
					? current
					: {
							id,
							kind: "text",
							editable: true,
							placed:
								canCompose &&
								contentRef.current !== null &&
								placedElementAt(contentRef.current, origTarget) === origTarget,
						},
			);

			useStore.getState().setEditingElement(id);
			useStore.getState().selectElement(id);

			requestAnimationFrame(() => {
				if (!pageRef.current) return;
				const target = pageRef.current.querySelector(
					`[data-id="${id}"]`,
				) as HTMLElement | null;
				if (!target) return;

				editingRef.current = { id, originalHtml, originalNodes, target };
				pageRef.current.classList.add("is-editing");

				target.contentEditable = "true";
				target.focus();
				const range = document.createRange();
				range.selectNodeContents(target);
				if (!selectAll) {
					range.collapse(false);
					const caret = point
						? document.caretPositionFromPoint?.(point.x, point.y)
						: null;
					if (caret && target.contains(caret.offsetNode)) {
						range.setStart(caret.offsetNode, caret.offset);
						range.collapse(true);
					}
				}
				const sel = window.getSelection();
				sel?.removeAllRanges();
				sel?.addRange(range);

				const onKeyDown = (ke: KeyboardEvent) => {
					if (ke.key === "Escape") {
						ke.preventDefault();
						target.removeEventListener("blur", onBlur);
						exitEdit(false);
					}
					if (ke.code === "Space") ke.stopPropagation();
				};
				const onBlur = () => {
					exitEdit(true);
				};
				const onPaste = (pe: ClipboardEvent) => {
					pe.preventDefault();
					const text = pe.clipboardData?.getData("text/plain") ?? "";
					const s = window.getSelection();
					if (!s?.rangeCount) return;
					const r = s.getRangeAt(0);
					r.deleteContents();
					r.insertNode(document.createTextNode(text));
					r.collapse(false);
					s.removeAllRanges();
					s.addRange(r);
				};

				target.addEventListener("keydown", onKeyDown);
				target.addEventListener("paste", onPaste as EventListener);
				requestAnimationFrame(() => target.addEventListener("blur", onBlur));

				(target as any).__editCleanup = () => {
					target.removeEventListener("keydown", onKeyDown);
					target.removeEventListener("blur", onBlur);
					target.removeEventListener("paste", onPaste as EventListener);
				};
			});
		},
		[canEditTemplate, canCompose],
	);

	const placement = useHandPlacement({
		doc,
		pageIndex,
		enabled: canPlace && showComposer,
		pageRef,
		suppressClickRef,
	});
	useLayoutEffect(() => {
		const inserted = placement.created;
		if (!inserted || !contentRef.current || !showComposer || !canPlace) return;
		const target = contentRef.current.querySelector<HTMLElement>(
			`[data-id="${CSS.escape(inserted.id)}"]`,
		);
		if (!target) return;

		setToolbar({
			id: inserted.id,
			kind: inserted.kind,

			editable: inserted.kind === "text",
			placed: true,
		});
		useStore.getState().selectElement(inserted.id);
		target.classList.add("selected");
		placement.clearCreated();
		if (inserted.kind === "text") startEdit(inserted.id, true);
	}, [placement.created, renderHtml, canPlace, showComposer, startEdit]);

	function exitEdit(commit: boolean) {
		const state = editingRef.current;
		if (!state) return;
		const { target, id, originalHtml, originalNodes } = state;

		target.contentEditable = "false";
		(target as any).__editCleanup?.();
		pageRef.current?.classList.remove("is-editing");

		if (commit) {
			const newHtml = target.innerHTML;
			if (newHtml !== originalHtml) {
				sendTextEdit(doc.name, pageIndex, id, newHtml);
			} else {
				useStore.getState().setEditingElement(null);
			}
		} else {
			target.replaceChildren(...originalNodes);
			useStore.getState().setEditingElement(null);
		}

		editingRef.current = null;
	}

	const openComment = useCallback(
		(id: string) => {
			dismissToolbar();
			useStore
				.getState()
				.openMessageField({ docName: doc.name, pageIndex, elementId: id });
		},
		[dismissToolbar, doc.name, pageIndex],
	);

	// Capture targets before links, item cards and live controls. Annotation
	// never enables HTML editing or changes the underlying document state.
	useEffect(() => {
		const canvas = pageRef.current;
		if (!canvas || !activePolicy.annotations) return;
		const annotate = (event: MouseEvent | KeyboardEvent) => {
			if (
				event instanceof KeyboardEvent &&
				(event.isComposing ||
					event.keyCode === 229 ||
					(event.key !== "Enter" && event.key !== " "))
			)
				return;
			if (!(event.target instanceof Element)) return;
			if (!canvas.contains(event.target)) return;
			const target = event.target.closest<Element>("[data-id]");
			const id = target?.getAttribute("data-id");
			event.preventDefault();
			event.stopImmediatePropagation();
			canvas.querySelectorAll("[data-id].selected").forEach((element) => {
				element.classList.remove("selected");
			});
			useStore.getState().setFocusedPage(doc.name, pageIndex);
			if (target && id) {
				target.classList.add("selected");
				openComment(id);
				return;
			}
			dismissToolbar();
			useStore.getState().openMessageField({
				docName: doc.name,
				pageIndex,
				...(event instanceof MouseEvent
					? { point: pagePoint(canvas, event) }
					: {}),
			});
		};
		canvas.setAttribute("tabindex", "0");
		canvas.setAttribute("role", "group");
		canvas.setAttribute(
			"aria-label",
			t("message_page_target", { page: pageIndex + 1 }),
		);
		const focusable: HTMLElement[] = [];
		for (const element of canvas.querySelectorAll<HTMLElement>("[data-id]")) {
			if (element.hasAttribute("tabindex")) continue;
			element.setAttribute("tabindex", "0");
			focusable.push(element);
		}
		const preventControlFocus = (event: PointerEvent) => {
			if (
				event.target instanceof Element &&
				event.target.closest(
					"input, select, textarea, [contenteditable='true']",
				)
			)
				event.preventDefault();
		};
		canvas.addEventListener("click", annotate, true);
		canvas.addEventListener("keydown", annotate, true);
		canvas.addEventListener("pointerdown", preventControlFocus, true);
		return () => {
			canvas.removeEventListener("click", annotate, true);
			canvas.removeEventListener("keydown", annotate, true);
			canvas.removeEventListener("pointerdown", preventControlFocus, true);
			canvas.querySelectorAll("[data-id].selected").forEach((element) => {
				element.classList.remove("selected");
			});
			for (const element of focusable) element.removeAttribute("tabindex");
			canvas.removeAttribute("tabindex");
			canvas.removeAttribute("role");
			canvas.removeAttribute("aria-label");
		};
	}, [
		activePolicy.annotations,
		dismissToolbar,
		doc.name,
		pageIndex,
		openComment,
		renderHtml,
		t,
	]);

	const messageAnchor = useStore((s) =>
		s.messageAnchor?.docName === doc.name &&
		s.messageAnchor.pageIndex === pageIndex
			? s.messageAnchor
			: null,
	);
	useEffect(() => {
		const canvas = pageRef.current;
		if (!canvas || !activePolicy.annotations || messageAnchor?.elementId)
			return;
		canvas.querySelectorAll("[data-id].selected").forEach((element) => {
			element.classList.remove("selected");
		});
	}, [activePolicy.annotations, messageAnchor]);

	const applyPlaceholder = useCallback(
		(id: string, placeholder: string) => {
			if (!placeholder || !pageRef.current) return;
			const target = pageRef.current.querySelector(
				`[data-id="${id}"]`,
			) as HTMLElement | null;
			if (!target) return;
			sendTextEdit(doc.name, pageIndex, id, `{{ ${placeholder} }}`);
			setToolbar(null);
		},
		[doc.name, pageIndex],
	);

	const activateStateButton = useCallback(
		(target: HTMLElement) => {
			if (!stateView || !canUseStateControls) return;
			const pointer = target.dataset.maketPath;
			const type = target.dataset.maketType;
			if (!pointer || !type) return;
			if (canPersistState && stateDocumentPending) return;
			let value: unknown;
			if (Object.hasOwn(localStateValues, pointer)) {
				value = localStateValues[pointer];
			} else {
				try {
					value = readJsonPointer(stateView.data, pointer);
				} catch {
					return;
				}
			}
			if (
				type !== "string" &&
				type !== "number" &&
				type !== "boolean" &&
				type !== "null"
			)
				return;
			const rect = target.getBoundingClientRect();
			setStateEditor({
				pointer,
				type,
				value: isTerminalStateValue(value) ? value : null,
				top: Math.min(window.innerHeight - 128, rect.bottom + 8),
				left: Math.min(window.innerWidth - 292, Math.max(12, rect.left)),
			});
		},
		[
			canPersistState,
			canUseStateControls,
			localStateValues,
			stateDocumentPending,
			stateView,
		],
	);

	const authoritativeStateValue = useCallback(
		(pointer: string): unknown => {
			try {
				return readJsonPointer(stateView?.data ?? {}, pointer);
			} catch {
				return undefined;
			}
		},
		[stateView?.data],
	);

	const writeDeclaredStateValue = useCallback(
		(target: HTMLElement) => {
			if (!stateView || !canUseStateControls) return;
			const pointer = target.dataset.maketPath;
			const type = target.dataset.maketType;
			const raw = target.getAttribute(stateActionValueAttribute);
			if (
				!pointer ||
				raw === null ||
				(type !== "string" &&
					type !== "number" &&
					type !== "boolean" &&
					type !== "null")
			)
				return;
			const value = parseDeclaredStateValue(raw, type);
			if (value === undefined) return;
			if (activePolicy.stateControls === "local") {
				setLocalStateValues((current) => ({ ...current, [pointer]: value }));
				return;
			}
			if (!canPersistState || stateDocumentPending) return;
			if (readJsonPointer(stateView.data, pointer) === value) return;
			sendStateValuePatch(doc.name, pointer, stateView.revision, value);
		},
		[
			activePolicy.stateControls,
			canPersistState,
			canUseStateControls,
			doc.name,
			stateDocumentPending,
			stateView,
		],
	);

	const commitStateStringValue = useCallback(
		(pointer: string, value: string): "sent" | "unchanged" | "restored" => {
			if (!stateView) return "restored";
			if (activePolicy.stateControls === "local") return "unchanged";
			const authoritative = authoritativeStateValue(pointer);
			if (
				!canPersistState ||
				stateDocumentPending ||
				(authoritative !== undefined && typeof authoritative !== "string")
			)
				return "restored";
			if (value === authoritative) return "unchanged";
			useStore.getState().setFocusedPage(doc.name, pageIndex);
			const requestId = sendStateValuePatch(
				doc.name,
				pointer,
				stateView.revision,
				value,
			);
			if (!requestId) return "restored";
			setStateEditor(null);
			return "sent";
		},
		[
			authoritativeStateValue,
			activePolicy.stateControls,
			canPersistState,
			doc.name,
			pageIndex,
			stateDocumentPending,
			stateView,
		],
	);

	const activateStateEnum = useCallback(
		(select: HTMLSelectElement) => {
			if (!stateView || !canPersistState || stateDocumentPending) return;
			useStore.getState().setFocusedPage(doc.name, pageIndex);
			const pointer = select.dataset.maketPath;
			if (!pointer || select.dataset.maketType !== "string") return;
			const authoritative = authoritativeStateValue(pointer);
			if (authoritative !== undefined && typeof authoritative !== "string")
				return;
			const options = Array.from(select.options)
				.filter((option) => !option.disabled)
				.map((option) => ({
					value: option.value,
					label: option.label || option.textContent || option.value,
				}));
			if (options.length === 0) return;
			const anchorIndex = Array.from(
				pageRef.current?.querySelectorAll<HTMLSelectElement>(
					"select[data-maket-bind][data-maket-path]",
				) ?? [],
			)
				.filter((candidate) => candidate.dataset.maketPath === pointer)
				.indexOf(select);
			if (anchorIndex < 0) return;
			const anchorRect = select.getBoundingClientRect();
			setEnumEditor({
				pointer,
				anchorIndex,
				anchorRect: {
					top: anchorRect.top,
					bottom: anchorRect.bottom,
					left: anchorRect.left,
					width: anchorRect.width,
				},
				options,
				selectedValue: authoritative ?? select.value,
				label: stateSelectLabel(select, t("state_value")),
			});
		},
		[
			authoritativeStateValue,
			canPersistState,
			doc.name,
			pageIndex,
			stateDocumentPending,
			stateView,
			t,
		],
	);

	useEffect(() => {
		const canvas = pageRef.current;
		if (!canvas || !liveState) return;
		canvas.toggleAttribute("inert", stateDocumentPending);
		return () => canvas.removeAttribute("inert");
	}, [liveState, stateDocumentPending]);

	useEffect(() => {
		if (!pageRef.current || !liveState) return;
		const el = pageRef.current;
		const restoreControl = (binding: StateFormControl, pointer: string) => {
			const authoritative = authoritativeStateValue(pointer);
			if (binding instanceof HTMLSelectElement) {
				binding.value = typeof authoritative === "string" ? authoritative : "";
				return;
			}
			if (binding instanceof HTMLTextAreaElement) {
				binding.value = typeof authoritative === "string" ? authoritative : "";
				return;
			}
			if (binding.type === "checkbox") {
				binding.checked = authoritative === true;
				return;
			}
			if (binding.type === "radio") {
				binding.checked = String(authoritative) === binding.value;
				return;
			}
			if (binding.type === "number") {
				binding.value =
					typeof authoritative === "number" ? String(authoritative) : "";
				return;
			}
			if (isStringInput(binding)) {
				binding.value = typeof authoritative === "string" ? authoritative : "";
			}
		};
		const commitStringControl = (
			binding: StateStringControl,
		): "sent" | "unchanged" | "restored" => {
			const pointer = binding.dataset.maketPath;
			if (!pointer) return "restored";
			const result = commitStateStringValue(pointer, binding.value);
			if (result === "restored") {
				restoreControl(binding, pointer);
			}
			return result;
		};
		const onPointerDown = (event: PointerEvent) => {
			if (event.button !== 0) return;
			const target = event.target;
			if (!(target instanceof HTMLElement)) return;
			const select = target.closest(
				"select[data-maket-bind][data-maket-path]",
			) as HTMLSelectElement | null;
			if (!select) return;
			if (!canUseStateControls) {
				event.preventDefault();
				event.stopPropagation();
				return;
			}
			if (!canPersistState) return;
			event.preventDefault();
			event.stopPropagation();
			select.focus({ preventScroll: true });
			activateStateEnum(select);
		};
		const onClick = (event: MouseEvent) => {
			const binding = (event.target as HTMLElement).closest(
				'button[type="button"][data-maket-bind][data-maket-path]',
			) as HTMLButtonElement | null;
			if (!binding) return;
			event.preventDefault();
			event.stopPropagation();
			useStore.getState().setFocusedPage(doc.name, pageIndex);
			if (binding.hasAttribute(stateActionValueAttribute)) {
				writeDeclaredStateValue(binding);
				return;
			}
			activateStateButton(binding);
		};
		const onChange = (event: Event) => {
			const target = event.target;
			if (!(target instanceof HTMLElement) || !stateView) return;
			const binding = target.closest(
				'input[type="checkbox"][data-maket-bind][data-maket-path], input[type="radio"][data-maket-bind][data-maket-path], input[type="text"][data-maket-bind][data-maket-path], input[type="email"][data-maket-bind][data-maket-path], input[type="date"][data-maket-bind][data-maket-path], input[type="time"][data-maket-bind][data-maket-path], input[type="datetime-local"][data-maket-bind][data-maket-path], input[type="number"][data-maket-bind][data-maket-path], textarea[data-maket-bind][data-maket-path], select[data-maket-bind][data-maket-path]',
			) as StateFormControl | null;
			if (!binding) return;
			const pointer = binding.dataset.maketPath;
			if (!pointer) return;
			if (
				isTextControl(binding) &&
				textCommitRef.current.get(binding) === binding.value
			) {
				textCommitRef.current.delete(binding);
				return;
			}
			if (isStringControl(binding)) {
				commitStringControl(binding as StateStringControl);
				return;
			}
			if (activePolicy.stateControls === "local") return;
			if (!canPersistState) {
				restoreControl(binding, pointer);
				return;
			}
			if (stateDocumentPending) {
				restoreControl(binding, pointer);
				return;
			}
			if (!(binding instanceof HTMLInputElement)) return;
			useStore.getState().setFocusedPage(doc.name, pageIndex);
			let nextValue: string | number | boolean;
			if (binding.type === "checkbox") nextValue = binding.checked;
			else if (binding.type === "radio") {
				if (!binding.checked) return;
				nextValue = binding.value;
			} else if (binding.type === "number") {
				nextValue = binding.valueAsNumber;
				if (!Number.isFinite(nextValue)) {
					restoreControl(binding, pointer);
					return;
				}
			} else return;
			const requestId = sendStateValuePatch(
				doc.name,
				pointer,
				stateView.revision,
				nextValue,
			);
			if (!requestId) {
				restoreControl(binding, pointer);
				return;
			}
			setStateEditor(null);
		};
		const onInput = (event: Event) => {
			const target = event.target;
			if (isTextControl(target)) {
				textCommitRef.current.delete(target);
			}
			if (
				target instanceof HTMLTextAreaElement &&
				target.matches("[data-maket-bind][data-maket-path]")
			) {
				fitBoundTextareaHeight(target);
			}
		};
		const onKeyDown = (event: KeyboardEvent) => {
			if (!canUseStateControls) {
				const target = event.target;
				if (
					target instanceof HTMLElement &&
					target.closest("[data-maket-bind][data-maket-path]")
				) {
					event.preventDefault();
				}
				return;
			}
			if (!canPersistState) return;
			handleLiveControlKeyDown(event, {
				activateEnum: activateStateEnum,
				commitString: commitStringControl,
				restore: restoreControl,
				textCommits: textCommitRef.current,
			});
		};
		el.addEventListener("pointerdown", onPointerDown);
		el.addEventListener("click", onClick);
		el.addEventListener("change", onChange);
		el.addEventListener("input", onInput);
		el.addEventListener("keydown", onKeyDown);
		return () => {
			el.removeEventListener("pointerdown", onPointerDown);
			el.removeEventListener("click", onClick);
			el.removeEventListener("change", onChange);
			el.removeEventListener("input", onInput);
			el.removeEventListener("keydown", onKeyDown);
		};
	}, [
		activateStateEnum,
		activateStateButton,
		writeDeclaredStateValue,
		activePolicy.stateControls,
		authoritativeStateValue,
		canPersistState,
		canUseStateControls,
		commitStateStringValue,
		doc.name,
		liveState,
		pageIndex,
		stateDocumentPending,
		statePatchPending,
		stateView,
	]);

	useEffect(() => {
		if (!pageRef.current || !liveState) return;
		pageRef.current
			.querySelectorAll<HTMLElement>("[data-maket-bind][data-maket-path]")
			.forEach((binding) => {
				const pointer = binding.dataset.maketPath;
				const key = pointer ? statePatchKey(doc.name, pointer) : "";
				const isPending = Boolean(key && statePatchPending[key]);
				const error = key ? statePatchErrors[key] : undefined;
				binding.toggleAttribute("data-maket-pending", isPending);
				binding.setAttribute("aria-busy", String(isPending));
				binding.setAttribute(
					"aria-disabled",
					String(!canUseStateControls || stateDocumentPending),
				);
				if (binding instanceof HTMLSelectElement) {
					binding.setAttribute("aria-haspopup", "listbox");
					binding.setAttribute("aria-expanded", "false");
				}
				if (error) binding.setAttribute("data-maket-error", error);
				else binding.removeAttribute("data-maket-error");
				if (error && pointer) {
					const authoritative = readJsonPointer(stateView?.data ?? {}, pointer);
					if (
						binding instanceof HTMLInputElement &&
						binding.type === "checkbox" &&
						typeof authoritative === "boolean"
					) {
						binding.checked = authoritative;
					}
					if (isTextControl(binding) && typeof authoritative === "string") {
						binding.value = authoritative;
					}
					if (
						binding instanceof HTMLSelectElement &&
						typeof authoritative === "string"
					) {
						binding.value = authoritative;
					}
					if (
						binding instanceof HTMLInputElement &&
						binding.type === "number" &&
						typeof authoritative === "number"
					) {
						binding.value = String(authoritative);
					}
					if (binding instanceof HTMLInputElement && binding.type === "radio") {
						binding.checked = String(authoritative) === binding.value;
					}
				}
			});
	}, [
		doc.name,
		canUseStateControls,
		liveState,
		renderHtml,
		statePatchErrors,
		statePatchPending,
		stateDocumentPending,
		stateView?.data,
	]);

	useEffect(() => {
		if (!pageRef.current || !liveState || !renderHtml) return;
		pageRef.current
			.querySelectorAll<HTMLTextAreaElement>(
				"textarea[data-maket-bind][data-maket-path]",
			)
			.forEach(fitBoundTextareaHeight);
	}, [liveState, renderHtml, stateView?.data]);

	useEffect(() => {
		setStateEditor(null);
		setEnumEditor(null);
	}, [stateMode, stateView?.revision]);

	useEffect(() => {
		if (activePolicy.authoring) return;
		if (editingRef.current) exitEdit(false);
		setToolbar(null);
		pageRef.current
			?.querySelectorAll("[data-id].selected")
			.forEach((element) => {
				element.classList.remove("selected");
			});
		useStore.getState().selectElement(null);
	}, [activePolicy.authoring]);

	const authoring = activePolicy.authoring;
	useEffect(() => {
		const canvas = pageRef.current;
		if (!canvas) return;
		const openInstantiatedDocument = (target: EventTarget | null) => {
			if (!(target instanceof Element)) return false;
			const action = target.closest<Element>(
				'[data-maket-action="open-document"][data-maket-document]',
			);
			const documentName = action?.getAttribute("data-maket-document");
			if (!documentName) return false;
			const owner = doc.meta?.structuredWorkspace;
			if (owner?.role === "collection") {
				useStore.getState().openWorkspaceDocument(documentName, {
					workspaceId: owner.workspaceId,
					collectionId: owner.collectionId,
				});
			} else {
				useStore.getState().openWorkspaceDocument(documentName);
			}
			return true;
		};
		const followPageLink = (event: MouseEvent) => {
			const targetPage = pageLinkTarget(event.target, doc);
			if (targetPage === undefined) return false;
			event.preventDefault();
			if (authoring && !followsPageLinkWhileAuthoring(event)) return false;
			event.stopPropagation();
			if (targetPage === null) return true;
			const request = { docName: doc.name, pageIndex: targetPage };
			if (!dispatchPageLink(canvas, request)) followCanvasPageLink(request);
			return true;
		};
		const onClick = (event: MouseEvent) => {
			if (activePolicy.annotations) return;
			if (followPageLink(event)) return;
			if (!openInstantiatedDocument(event.target)) return;
			event.preventDefault();
			event.stopPropagation();
		};
		const onKeyDown = (event: KeyboardEvent) => {
			if (activePolicy.annotations) return;
			if (event.key !== "Enter" && event.key !== " ") return;
			if (!openInstantiatedDocument(event.target)) return;
			event.preventDefault();
			event.stopPropagation();
		};
		canvas.addEventListener("click", onClick, true);
		canvas.addEventListener("keydown", onKeyDown, true);
		return () => {
			canvas.removeEventListener("click", onClick, true);
			canvas.removeEventListener("keydown", onKeyDown, true);
		};
	}, [activePolicy.annotations, authoring, doc, renderHtml]);

	const dismissEnumEditor = useCallback(
		(restoreFocus: boolean) => {
			if (!enumEditor) return;
			const { pointer, anchorIndex } = enumEditor;
			flushSync(() => setEnumEditor(null));
			if (restoreFocus && pageRef.current)
				findStateEnumAnchor(pageRef.current, {
					pointer,
					anchorIndex,
				})?.focus({ preventScroll: true });
		},
		[enumEditor],
	);

	useEffect(() => {
		if (!pageRef.current || !focused || !canInteract) return;
		const el = pageRef.current;

		const onClick = (e: MouseEvent) => {
			if (editingRef.current) return;
			if (suppressClickRef.current) {
				suppressClickRef.current = false;
				e.stopPropagation();
				return;
			}
			const target = (e.target as HTMLElement).closest(
				"[data-id]",
			) as HTMLElement | null;
			const pageBackground =
				target &&
				contentRef.current &&
				target.parentElement === contentRef.current &&
				!placedBoxOf(target) &&
				(target.dataset.id === PAGE_ROOT_ID ||
					(!isTextEditable(target) && target.querySelector("[data-id]")));
			if (!target || pageBackground) {
				useStore.getState().selectElement(null);
				setToolbar(null);
				return;
			}
			e.stopPropagation();
			const id = target.dataset.id;
			if (!id) return;
			if (composing && canEditTemplate && isTextEditable(target)) {
				useStore.getState().setFocusedPage(doc.name, pageIndex);
				startEdit(id, false, { x: e.clientX, y: e.clientY });
				return;
			}

			useStore.getState().setFocusedPage(doc.name, pageIndex);
			const docRoot = el.closest("[data-doc]");
			if (docRoot) {
				docRoot.querySelectorAll("[data-id].selected").forEach((e) => {
					(e as HTMLElement).classList.remove("selected");
				});
			}

			if (toolbar?.id === id) {
				useStore.getState().selectElement(null);
				setToolbar(null);
				return;
			}

			target.classList.add("selected");
			useStore.getState().selectElement(id);

			setToolbar({
				id,
				kind:
					target.tagName === "IMG"
						? "image"
						: isTextEditable(target)
							? "text"
							: target.tagName === "DIV" &&
									target.dataset.noedit !== undefined &&
									placedBoxOf(target)
								? "frame"
								: "element",

				editable: canEditTemplate && isTextEditable(target),
				placed:
					canCompose &&
					contentRef.current !== null &&
					placedElementAt(contentRef.current, target) === target,
			});
		};

		el.addEventListener("click", onClick);
		return () => {
			if (editingRef.current) exitEdit(false);
			el.removeEventListener("click", onClick);
		};
	}, [
		html,
		focused,
		toolbar?.id,
		canEditTemplate,
		canPlace,
		canCompose,
		composing,
		canInteract,
		doc.name,
		pageIndex,
	]);

	const margins = canvas.margins;

	const selectionTools =
		toolbar && showComposer ? (
			<ComposerSelection
				key={toolbar.id}
				selection={{
					editable: toolbar.editable,
					editing: isEditing,
				}}
				actions={{
					onStart: () => startEdit(toolbar.id),
					onFinish: () => exitEdit(true),
					onCancel: () => exitEdit(false),
					onPlaceholder: (value) => {
						if (editingRef.current) exitEdit(false);
						applyPlaceholder(toolbar.id, value);
					},
				}}
				placeholders={stateBacked ? [] : placeholderOptions}
			/>
		) : null;

	return (
		<>
			<div
				ref={pageRef}
				className={`page-canvas${activePolicy.annotations ? " is-annotating" : ""}${activePolicy.showPreviewOutline && (preview?.mode === "rendered" || liveState) ? " data-preview" : ""}${liveState ? " state-live" : ""}${activePolicy.surface === "reader" ? " reader-page" : ""}`}
				data-page={pageIndex}
				data-message-anchor={
					messageAnchor && !messageAnchor.elementId ? "" : undefined
				}
				data-auto-height={canvas.format === "AUTO" ? "true" : undefined}
				data-responsive-page={responsive ? "true" : undefined}
				data-document-mode={doc.dataModel}
				aria-busy={liveState ? stateDocumentPending : undefined}
				style={{
					width: `${canvas.w}mm`,
					height: canvas.format === "AUTO" ? "auto" : `${canvas.h}mm`,
					minHeight: canvas.format === "AUTO" ? "1mm" : undefined,
					display: canvas.format === "AUTO" ? "flow-root" : undefined,
					contentVisibility: canvas.format === "AUTO" ? "visible" : undefined,
					background: "var(--charte-color-bg, #ffffff)",
					color: "var(--charte-color-text, var(--charte-color-ink, #1f2937))",
					containIntrinsicSize: `${canvas.w}mm ${canvas.h}mm`,
					position: "relative",
					lineHeight: "normal",
					fontFamily: "initial",
					...charteVars,
					...(responsive
						? {
								width: "100%",
								height: "auto",
								minHeight: "1mm",
								display: "flow-root",
								fontSize: "1rem",
								contentVisibility: "visible",
								containerType: "inline-size",
								overflow: "auto",
								containIntrinsicSize: "none",
							}
						: {}),
				}}
			>
				<AuthoredPageHtml ref={contentRef} html={renderHtml} />
				{placement.preview && (
					<div
						data-placement-preview
						aria-hidden="true"
						className="pointer-events-none absolute border-2 border-dashed border-accent bg-accent/10"
						style={{
							left: `${placement.preview.left}mm`,
							top: `${placement.preview.top}mm`,
							width: `${placement.preview.width}mm`,
							height: `${placement.preview.height}mm`,
							zIndex: 9999,
						}}
					/>
				)}
				<div className="annotation-overlay" aria-hidden="true">
					{annotationMarkers.map((marker) => (
						<div
							key={marker.key}
							className={`annotation-marker${marker.note ? " annotation-marker-note" : ""}${marker.deletion ? " annotation-marker-delete" : ""}${marker.inset ? " annotation-marker-inset" : ""}`}
							data-annotation-marker={marker.elementId}
							style={{
								left: marker.left,
								top: marker.top,
								width: marker.width,
								height: marker.height,
							}}
						>
							{marker.note && <span className="annotation-marker-badge" />}
						</div>
					))}
					{pageNoteCount > 0 && (
						<div
							className="annotation-page-marker"
							data-annotation-page-marker=""
						>
							<MessageCircle size={16} strokeWidth={2.4} />
							<span>{pageNoteCount}</span>
						</div>
					)}
					{messageAnchor && !messageAnchor.elementId && (
						<div
							className="annotation-compose-pin"
							data-annotation-compose-pin=""
							style={
								messageAnchor.point
									? {
											left: messageAnchor.point.x,
											top: messageAnchor.point.y,
										}
									: undefined
							}
						>
							<svg viewBox="0 0 24 24" aria-hidden="true">
								<path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11Z" />
								<circle cx="12" cy="10" r="2.4" />
							</svg>
						</div>
					)}
				</div>
				{activePolicy.showGuides && margins && (
					<div
						className="margin-guide"
						style={{
							position: "absolute",
							top: `${margins.top}mm`,
							right: `${margins.right}mm`,
							bottom: `${margins.bottom}mm`,
							left: `${margins.left}mm`,
							border: "1px dashed rgba(0,180,220,0.7)",
							pointerEvents: "none",
							zIndex: 9999,
						}}
					/>
				)}
				{canPlace && placedBox && (
					<div
						data-placed-selection={selectedPlacedId ?? ""}
						aria-hidden="true"
						className="placed-selection"
						style={{
							left: `${placedBox.left}mm`,
							top: `${placedBox.top}mm`,
							width: `${placedBox.width}mm`,
							height: `${placedBox.height}mm`,
						}}
					>
						{RESIZE_HANDLES.map((handle) => (
							<div
								key={handle}
								data-resize-handle={handle}
								title={t("hand_resize")}
								className={`placed-handle placed-handle-${handle}`}
								onPointerDown={(event) => startResize(event, handle)}
							/>
						))}
					</div>
				)}
				{activePolicy.showDiagnostics && collectionRender.error && (
					<div className="absolute top-2 left-2 right-2 z-[10000] rounded-md border border-danger/40 bg-danger/10 px-2 py-1 text-[0.625rem] font-semibold text-danger shadow-sm">
						{t("collection_preview_error")}: {collectionRender.error}
					</div>
				)}
			</div>
			{showComposer && composerHost
				? createPortal(
						<HandComposePanel
							doc={doc}
							pageIndex={pageIndex}
							reason={composeReason}
							placement={placement}
							selectionActions={
								toolbar
									? {
											id: toolbar.id,
											kind: toolbar.kind,
											canRemove: toolbar.placed,
											onComment: () => {
												if (editingRef.current) exitEdit(true);
												openComment(toolbar.id);
											},
											onRemove: () => {
												if (editingRef.current) exitEdit(false);
												sendRemovePlacedElement(
													doc.name,
													pageIndex,
													toolbar.id,
												);
												setToolbar(null);
											},
										}
									: undefined
							}
							selection={
								selectedPlacedId && placedBox
									? { id: selectedPlacedId, box: placedBox }
									: null
							}
						>
							{toolbar && (isEditing || toolbar.editable) && (
								<section data-composer-selection={toolbar.id}>
									{selectionTools}
								</section>
							)}
						</HandComposePanel>,
						composerHost,
					)
				: null}
			{stateEditor &&
				stateView &&
				createPortal(
					<StateValueEditor
						state={stateEditor}
						onCancel={() => setStateEditor(null)}
						onSubmit={(value) => {
							if (activePolicy.stateControls === "local") {
								setLocalStateValues((current) => ({
									...current,
									[stateEditor.pointer]: value,
								}));
								setStateEditor(null);
								return;
							}
							if (stateDocumentPending) return;
							const requestId = sendStateValuePatch(
								doc.name,
								stateEditor.pointer,
								stateView.revision,
								value,
							);
							if (requestId) setStateEditor(null);
						}}
					/>,
					document.body,
				)}
			{enumEditor &&
				pageRef.current &&
				createPortal(
					<StateEnumSelect
						state={enumEditor}
						root={pageRef.current}
						onCancel={dismissEnumEditor}
						onSubmit={(value) => {
							const result = commitStateStringValue(enumEditor.pointer, value);
							if (result !== "restored") dismissEnumEditor(true);
						}}
					/>,
					document.body,
				)}
		</>
	);
});

interface LiveControlKeyContext {
	activateEnum: (select: HTMLSelectElement) => void;
	commitString: (
		binding: StateStringControl,
	) => "sent" | "unchanged" | "restored";
	restore: (binding: StateFormControl, pointer: string) => void;
	textCommits: WeakMap<StateTextControl, string>;
}

type StateTextControl = HTMLInputElement | HTMLTextAreaElement;
type StateStringControl =
	| HTMLInputElement
	| HTMLTextAreaElement
	| HTMLSelectElement;
type StateFormControl = StateStringControl;

const STRING_INPUT_TYPES = new Set([
	"text",
	"email",
	"date",
	"time",
	"datetime-local",
]);

function isStringInput(value: unknown): value is HTMLInputElement {
	return (
		value instanceof HTMLInputElement && STRING_INPUT_TYPES.has(value.type)
	);
}

export { fitBoundTextareaHeight } from "@maket/shared";

function isTextControl(value: unknown): value is StateTextControl {
	return value instanceof HTMLTextAreaElement || isStringInput(value);
}

function isStringControl(value: unknown): boolean {
	return (
		value instanceof HTMLSelectElement ||
		value instanceof HTMLTextAreaElement ||
		isStringInput(value)
	);
}

function handleLiveControlKeyDown(
	event: KeyboardEvent,
	context: LiveControlKeyContext,
): void {
	if (handleEnumControlKeyDown(event, context.activateEnum)) return;
	handleTextControlKeyDown(event, context);
}

function handleEnumControlKeyDown(
	event: KeyboardEvent,
	activate: (select: HTMLSelectElement) => void,
): boolean {
	const target = event.target;
	if (
		!(target instanceof HTMLSelectElement) ||
		!target.matches("[data-maket-bind][data-maket-path]") ||
		event.isComposing ||
		event.keyCode === 229 ||
		(event.key !== "Enter" && event.key !== " " && event.key !== "ArrowDown")
	)
		return false;
	event.preventDefault();
	event.stopPropagation();
	activate(target);
	return true;
}

function handleTextControlKeyDown(
	event: KeyboardEvent,
	context: LiveControlKeyContext,
): void {
	const target = event.target;
	if (
		!isTextControl(target) ||
		!target.matches("[data-maket-bind][data-maket-path]")
	)
		return;
	event.stopPropagation();
	const pointer = target.dataset.maketPath;
	if (!pointer) return;
	if (event.key === "Escape") {
		event.preventDefault();
		context.textCommits.delete(target);
		context.restore(target, pointer);
		return;
	}
	if (
		event.key !== "Enter" ||
		event.isComposing ||
		event.keyCode === 229 ||
		(target instanceof HTMLTextAreaElement && !event.metaKey && !event.ctrlKey)
	)
		return;
	event.preventDefault();
	const result = context.commitString(target);
	if (result !== "restored") context.textCommits.set(target, target.value);
}

function stateSelectLabel(select: HTMLSelectElement, fallback: string): string {
	if (select.getAttribute("aria-label"))
		return select.getAttribute("aria-label") ?? "";
	const label = select.labels?.[0];
	if (label) {
		const copy = label.cloneNode(true) as HTMLLabelElement;
		copy.querySelectorAll("select").forEach((element) => {
			element.remove();
		});
		if (copy.textContent?.trim()) return copy.textContent.trim();
	}
	return fallback;
}

function StateValueEditor({
	state,
	onCancel,
	onSubmit,
}: {
	state: StateValueEditorState;
	onCancel: () => void;
	onSubmit: (value: string | number | boolean | null) => void;
}) {
	const t = useT();
	const [value, setValue] = useState(
		typeof state.value === "string" || typeof state.value === "number"
			? String(state.value)
			: "",
	);
	const [booleanValue, setBooleanValue] = useState(state.value === true);
	const [invalid, setInvalid] = useState(false);
	const inputRef = useRef<HTMLInputElement>(null);

	useEffect(() => {
		inputRef.current?.focus();
		inputRef.current?.select();
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") onCancel();
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [onCancel]);

	return (
		<form
			data-state-value-editor
			aria-label={t("state_edit_value")}
			className="fixed z-[var(--z-popover)] w-[280px] rounded-xl border border-border bg-panel p-3 shadow-[0_16px_48px_rgba(0,0,0,0.18)]"
			style={{ top: state.top, left: state.left }}
			onSubmit={(event) => {
				event.preventDefault();
				if (state.type === "number") {
					const number = Number(value);
					if (value.trim() === "" || !Number.isFinite(number)) {
						setInvalid(true);
						return;
					}
					onSubmit(number);
					return;
				}
				if (state.type === "boolean") {
					onSubmit(booleanValue);
					return;
				}
				if (state.type === "null") {
					onSubmit(null);
					return;
				}
				onSubmit(value);
			}}
		>
			<label
				className="mb-1.5 block text-xs font-semibold text-text-2"
				htmlFor="maket-state-value"
			>
				{t("state_value")}
			</label>
			{state.type === "boolean" ? (
				<input
					ref={inputRef}
					id="maket-state-value"
					type="checkbox"
					checked={booleanValue}
					onChange={(event) => setBooleanValue(event.target.checked)}
					className="size-5 accent-accent"
				/>
			) : state.type === "null" ? (
				<input
					ref={inputRef}
					id="maket-state-value"
					type="text"
					value="null"
					readOnly
					className="h-9 w-full rounded-lg border border-border bg-input px-3 font-mono text-sm text-text-1 outline-hidden focus-visible:outline-2 focus-visible:outline-accent"
				/>
			) : (
				<input
					ref={inputRef}
					id="maket-state-value"
					type={state.type === "number" ? "number" : "text"}
					step="any"
					value={value}
					onChange={(event) => {
						setValue(event.target.value);
						setInvalid(false);
					}}
					aria-invalid={invalid}
					className="h-9 w-full rounded-lg border border-border bg-input px-3 text-sm text-text-1 outline-hidden focus:border-accent focus-visible:outline-2 focus-visible:outline-accent"
				/>
			)}
			{invalid && (
				<p className="mt-1 text-xs text-danger">{t("state_invalid_number")}</p>
			)}
			<div className="mt-3 flex justify-end gap-2">
				<button
					type="button"
					onClick={onCancel}
					className="h-8 rounded-lg px-3 text-xs font-semibold text-text-2 hover:bg-input"
				>
					{t("cancel")}
				</button>
				<button
					type="submit"
					className="h-8 rounded-lg bg-accent px-3 text-xs font-semibold text-accent-contrast hover:brightness-95"
				>
					{t("save")}
				</button>
			</div>
		</form>
	);
}

// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
// Pointer adapter: resolves the placed element under the pointer with the
// hand-editing geometry helpers and hands the move to the canvas gesture.
/** Starts moving the placed element under a primary pointer press. */
function startPlacedMove(
	event: PointerEvent,
	context: {
		content: HTMLElement | null;
		page: { w: number; h: number };
		run: (
			event: PointerEvent,
			element: HTMLElement,
			next: (dx: number, dy: number) => PlacedBox,
		) => void;
	},
): void {
	if (event.button !== 0 || !context.content) return;
	const element = placedElementAt(context.content, event.target);
	const box = element ? placedBoxOf(element) : null;
	if (!element || !box) return;
	event.preventDefault();
	context.run(event, element, (dx, dy) => movedBox(box, dx, dy, context.page));
}

/** The pointer position on a page, in the page's own unscaled pixels. */
function pagePoint(
	canvas: HTMLElement,
	event: MouseEvent,
): { x: number; y: number } {
	const rect = canvas.getBoundingClientRect();
	const scaleX = rect.width ? canvas.offsetWidth / rect.width : 1;
	const scaleY = rect.height ? canvas.offsetHeight / rect.height : 1;
	return {
		x: Math.round((event.clientX - rect.left) * scaleX),
		y: Math.round((event.clientY - rect.top) * scaleY),
	};
}
