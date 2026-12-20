import type {
	ActivityKey,
	Collection,
	DocumentStateClientView,
	ElementAddResultSignal,
	LocalizedMessage,
	PageChangeResultSignal,
	PlacedBox,
	PlacedElementKind,
	Settings,
	ToastKey,
	WorkspaceCommand,
	WorkspaceSignal,
} from "@maket/shared";
import {
	readJsonPointer,
	type StructuredWorkspaceRenderTarget,
} from "@maket/shared";
import { setLang, type TranslationKey, translate } from "../i18n/useT";
import { browserBasePath, linkedDocumentId } from "../lib/browserBasePath";
import type { DocSummary, Document } from "./types";
import {
	hasPendingStatePatchForDocument,
	knownStructuredItems,
	type PendingMessage,
	rememberStructuredItem,
	useStore,
} from "./useStore";
import { requestFit } from "./zoomBridge";

/** Typed façades over `translate`, so a signal key is checked at compile time. */
export function translateBubble(
	key: ActivityKey,
	params?: Record<string, string | number>,
): string {
	return translate(key, params);
}

export function translateToast(
	key: ToastKey,
	params?: Record<string, string | number>,
): string {
	return translate(key, params);
}

let ws: WebSocket | null = null;
let pendingCompose: { name: string; category: string; until: number } | null =
	null;
const backgroundLoadDocs = new Set<string>();
const requestedLoadDocs = new Map<string, number>();
const cancelledLoadDocs = new Set<string>();
const annotationCreateRequests = new Map<
	string,
	{
		resolve: (outcome: AnnotationCreateOutcome) => void;
		timeout: ReturnType<typeof setTimeout>;
	}
>();

export interface AnnotationCreateOutcome {
	ok: boolean;
	error?: string;
}

export function sendTextEdit(
	docName: string,
	pageIndex: number,
	elementId: string,
	html: string,
): void {
	wsSend({ type: "text_edit", docName, pageIndex, elementId, html });
}

export function sendCreateDocument(name: string, category: string): void {
	if (
		wsSend({ type: "document_create", name, category }) &&
		!useStore.getState().docList.some((doc) => doc.name === name)
	)
		pendingCompose = { name, category, until: Date.now() + 30_000 };
}

type PageChangeOutcome =
	| Omit<Extract<PageChangeResultSignal, { ok: true }>, "type" | "requestId">
	| Omit<Extract<PageChangeResultSignal, { ok: false }>, "type" | "requestId">;
const pageRequests = new Map<string, (result: PageChangeOutcome) => void>();
function sendPageCommand(
	command:
		| { type: "page_add"; docName: string }
		| { type: "page_remove"; docName: string; pageId: string },
): Promise<PageChangeOutcome> {
	const requestId = crypto.randomUUID();
	return new Promise((resolve) => {
		const timer = setTimeout(
			() =>
				pageRequests.get(requestId)?.({
					ok: false,
					error: translate("hand_placement_timeout"),
				}),
			10_000,
		);
		pageRequests.set(requestId, (result) => {
			clearTimeout(timer);
			pageRequests.delete(requestId);
			resolve(result);
		});
		if (!wsSend({ ...command, requestId }))
			pageRequests.get(requestId)?.({
				ok: false,
				error: translate("hand_placement_not_sent"),
			});
	});
}
export function sendAddPage(docName: string): Promise<PageChangeOutcome> {
	return sendPageCommand({ type: "page_add", docName });
}
export function sendRemovePage(
	docName: string,
	pageId: string,
): Promise<PageChangeOutcome> {
	return sendPageCommand({ type: "page_remove", docName, pageId });
}

export function sendCanvasFormat(
	docName: string,
	format: string,
	orientation: "portrait" | "landscape",
): void {
	wsSend({ type: "canvas_format_set", docName, format, orientation });
}

type PlacementOutcome =
	| Omit<Extract<ElementAddResultSignal, { ok: true }>, "type" | "requestId">
	| Omit<Extract<ElementAddResultSignal, { ok: false }>, "type" | "requestId">;
const placementRequests = new Map<
	string,
	{
		resolve: (result: PlacementOutcome) => void;
		timeout: ReturnType<typeof setTimeout>;
	}
>();

function settlePlacement(requestId: string, result: PlacementOutcome): void {
	const request = placementRequests.get(requestId);
	if (!request) return;
	clearTimeout(request.timeout);
	placementRequests.delete(requestId);
	request.resolve(result);
}

export function sendAddPlacedElement(
	docName: string,
	pageIndex: number,
	element: {
		kind: PlacedElementKind;
		box: PlacedBox;
		asset?: string;
		text?: string;
	},
): Promise<PlacementOutcome> {
	const requestId = crypto.randomUUID();
	return new Promise((resolve) => {
		const timeout = setTimeout(
			() =>
				settlePlacement(requestId, {
					ok: false,
					error: translate("hand_placement_timeout"),
				}),
			10_000,
		);
		placementRequests.set(requestId, { resolve, timeout });
		if (
			!wsSend({
				type: "element_add",
				requestId,
				docName,
				pageIndex,
				...element,
			})
		)
			settlePlacement(requestId, {
				ok: false,
				error: translate("hand_placement_not_sent"),
			});
	});
}

export function sendPlacedElementBox(
	docName: string,
	pageIndex: number,
	elementId: string,
	box: PlacedBox,
): void {
	wsSend({ type: "element_box_set", docName, pageIndex, elementId, box });
}

export function sendRemovePlacedElement(
	docName: string,
	pageIndex: number,
	elementId: string,
): void {
	wsSend({ type: "element_remove", docName, pageIndex, elementId });
}

/** A state patch command, as the Maket form sends it. */
export type StatePatchCommand = Extract<
	WorkspaceCommand,
	{ type: "state_patch" }
>;

/** Where state patches go instead of the WebSocket, for a reader that is
 * not connected to Maket over it (the reader of MCP Apps hosts). The
 * transport settles each request with `settleStatePatch`. */
let statePatchTransport: ((command: StatePatchCommand) => void) | null = null;

export function setStatePatchTransport(
	transport: ((command: StatePatchCommand) => void) | null,
): void {
	statePatchTransport = transport;
}

/** Hand a state patch to the transport; it stays pending until the
 * transport settles it or it times out. */
function sendThroughTransport(
	transport: (command: StatePatchCommand) => void,
	command: StatePatchCommand,
	pointer: string,
): string {
	const { docName, requestId } = command;
	useStore.getState().beginStatePatch(docName, pointer, requestId);
	transport(command);
	setTimeout(
		() =>
			useStore
				.getState()
				.timeoutStatePatch(requestId, translate("state_update_timed_out")),
		10_000,
	);
	return requestId;
}

export function sendStateValuePatch(
	docName: string,
	pointer: string,
	expectedRevision: number,
	value: null | string | number | boolean,
): string | null {
	if (
		hasPendingStatePatchForDocument(
			useStore.getState().statePatchPending,
			docName,
		)
	) {
		return null;
	}
	let op: "replace" | "add" = "replace";
	const state = useStore.getState().documentStates[docName];
	if (state) {
		try {
			readJsonPointer(state.data, pointer);
		} catch {
			op = "add";
		}
	}
	const requestId = crypto.randomUUID();
	const command: StatePatchCommand = {
		type: "state_patch",
		requestId,
		docName,
		expectedRevision,
		operation: { op, path: pointer, value },
	};
	if (statePatchTransport)
		return sendThroughTransport(statePatchTransport, command, pointer);
	const sent = wsSend(command);
	if (!sent) {
		useStore.getState().beginStatePatch(docName, pointer, requestId);
		useStore
			.getState()
			.settleStatePatch(requestId, translate("state_update_not_sent"));
		return null;
	}
	useStore.getState().beginStatePatch(docName, pointer, requestId);
	setTimeout(
		() =>
			useStore
				.getState()
				.timeoutStatePatch(requestId, translate("state_update_timed_out")),
		10_000,
	);
	return requestId;
}

type SvgElementSpec = [tag: string, attrs: Record<string, string>];

// Lucide icon SVG primitives (subset)
const LUCIDE_SHAPES: Record<string, SvgElementSpec[]> = {
	"image-plus": [
		["path", { d: "M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7" }],
		["line", { x1: "16", x2: "22", y1: "5", y2: "5" }],
		["line", { x1: "19", x2: "19", y1: "2", y2: "8" }],
		["circle", { cx: "9", cy: "9", r: "2" }],
		["path", { d: "m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" }],
	],
	"trash-2": [
		["path", { d: "M3 6h18" }],
		["path", { d: "M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" }],
		["path", { d: "M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" }],
		["line", { x1: "10", x2: "10", y1: "11", y2: "17" }],
		["line", { x1: "14", x2: "14", y1: "11", y2: "17" }],
	],
	"file-pen": [
		[
			"path",
			{
				d: "M12 22h6a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v10",
			},
		],
		["path", { d: "M14 2v4a2 2 0 0 0 2 2h4" }],
		["path", { d: "M10.4 12.6a2 2 0 0 0-3 3L12 20l4 1-1-4Z" }],
	],
	wrench: [
		[
			"path",
			{
				d: "M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z",
			},
		],
	],
	"file-plus": [
		[
			"path",
			{ d: "M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" },
		],
		["path", { d: "M14 2v4a2 2 0 0 0 2 2h4" }],
		["path", { d: "M9 15h6" }],
		["path", { d: "M12 18v-6" }],
	],
	save: [
		[
			"path",
			{
				d: "M15.2 3a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z",
			},
		],
		["path", { d: "M17 21v-7a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v7" }],
		["path", { d: "M7 3v4a1 1 0 0 0 1 1h7" }],
	],
	"folder-open": [
		[
			"path",
			{
				d: "m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2",
			},
		],
	],
	palette: [
		["circle", { cx: "13.5", cy: "6.5", r: ".5", fill: "currentColor" }],
		["circle", { cx: "17.5", cy: "10.5", r: ".5", fill: "currentColor" }],
		["circle", { cx: "8.5", cy: "7.5", r: ".5", fill: "currentColor" }],
		["circle", { cx: "6.5", cy: "12.5", r: ".5", fill: "currentColor" }],
		[
			"path",
			{
				d: "M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z",
			},
		],
	],
	download: [
		["path", { d: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" }],
		["polyline", { points: "7 10 12 15 17 10" }],
		["line", { x1: "12", x2: "12", y1: "15", y2: "3" }],
	],
	pin: [
		["line", { x1: "12", x2: "12", y1: "17", y2: "22" }],
		[
			"path",
			{
				d: "M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z",
			},
		],
	],
	"check-circle": [
		["path", { d: "M22 11.08V12a10 10 0 1 1-5.93-9.14" }],
		["path", { d: "m9 11 3 3L22 4" }],
	],
	zap: [
		[
			"path",
			{
				d: "M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z",
			},
		],
	],
	info: [
		["circle", { cx: "12", cy: "12", r: "10" }],
		["path", { d: "M12 16v-4" }],
		["path", { d: "M12 8h.01" }],
	],
	scan: [
		["path", { d: "M3 7V5a2 2 0 0 1 2-2h2" }],
		["path", { d: "M17 3h2a2 2 0 0 1 2 2v2" }],
		["path", { d: "M21 17v2a2 2 0 0 1-2 2h-2" }],
		["path", { d: "M7 21H5a2 2 0 0 1-2-2v-2" }],
	],
	camera: [
		[
			"path",
			{
				d: "M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z",
			},
		],
		["circle", { cx: "12", cy: "13", r: "3" }],
	],
	tag: [
		[
			"path",
			{
				d: "M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z",
			},
		],
		["circle", { cx: "7.5", cy: "7.5", r: ".5", fill: "currentColor" }],
	],
};

function createLucideSvg(icon: string): SVGSVGElement | null {
	const shapes = LUCIDE_SHAPES[icon];
	if (!shapes) return null;
	const ns = "http://www.w3.org/2000/svg";
	const svg = document.createElementNS(ns, "svg");
	svg.setAttribute("width", "16");
	svg.setAttribute("height", "16");
	svg.setAttribute("viewBox", "0 0 24 24");
	svg.setAttribute("fill", "none");
	svg.setAttribute("stroke", "currentColor");
	svg.setAttribute("stroke-width", "2");
	svg.setAttribute("stroke-linecap", "round");
	svg.setAttribute("stroke-linejoin", "round");
	svg.setAttribute("aria-hidden", "true");
	svg.style.flexShrink = "0";
	for (const [tag, attrs] of shapes) {
		const node = document.createElementNS(ns, tag);
		for (const [key, value] of Object.entries(attrs)) {
			node.setAttribute(key, value);
		}
		svg.appendChild(node);
	}
	return svg;
}

function spawnBubble(text: string, icon?: string) {
	if (!text.trim()) return;
	const state = useStore.getState();
	if (state.workspaceView === "reading") return;
	const bubble = document.createElement("div");
	bubble.dataset.maketActivity = "";
	bubble.setAttribute("role", "status");
	const svg = icon ? createLucideSvg(icon) : null;
	if (svg) bubble.appendChild(svg);
	const label = document.createElement("span");
	label.textContent = text;
	bubble.appendChild(label);
	const reduceMotion =
		typeof window.matchMedia === "function" &&
		window.matchMedia("(prefers-reduced-motion: reduce)").matches;
	Object.assign(bubble.style, {
		position: "fixed",
		top: "64px",
		right: "72px",
		background: "var(--color-accent, #10B981)",
		color: "var(--color-accent-contrast, #000000)",
		fontSize: "0.8125rem",
		fontWeight: "600",
		padding: "10px 18px",
		borderRadius: "24px",
		pointerEvents: "none",
		zIndex: "9999",
		whiteSpace: "nowrap",
		boxShadow:
			"0 4px 16px color-mix(in oklab, var(--color-accent) 35%, transparent)",
		animation: reduceMotion ? "none" : "bubbleDown 2.5s ease-out forwards",
		display: "flex",
		alignItems: "center",
		gap: "8px",
		fontFamily: "-apple-system, BlinkMacSystemFont, 'Inter', sans-serif",
	});
	document.body.appendChild(bubble);
	setTimeout(() => bubble.remove(), 2500);
}

function spawnToast(text: string, level: string, duration: number): void {
	if (!text.trim()) return;
	let region = document.getElementById("maket-toast-region");
	if (!region) {
		region = document.createElement("div");
		region.id = "maket-toast-region";
		region.setAttribute("role", "region");
		region.setAttribute("aria-label", "Notifications");
		document.body.appendChild(region);
	}
	Object.assign(region.style, {
		position: "fixed",
		top: "64px",
		bottom: "auto",
		right: "72px",
		display: "flex",
		flexDirection: "column",
		gap: "8px",
		alignItems: "flex-end",
		pointerEvents: "none",
		zIndex: "var(--z-toast, 9999)",
	});
	const toast = document.createElement("div");
	toast.setAttribute("role", level === "error" ? "alert" : "status");
	const message = document.createElement("span");
	message.textContent = text;
	toast.appendChild(message);
	const backgrounds: Record<string, string> = {
		success: "#047857",
		error: "#b91c1c",
		warning: "#b45309",
		info: "#1f2937",
	};
	Object.assign(toast.style, {
		display: "flex",
		alignItems: "center",
		gap: "10px",
		pointerEvents: "auto",
		maxWidth: "360px",
		background: backgrounds[level] ?? backgrounds.info,
		color: "white",
		fontSize: "0.8125rem",
		fontWeight: "600",
		padding: "10px 14px",
		borderRadius: "10px",
		boxShadow: "0 8px 24px rgba(0,0,0,0.2)",
		opacity: "1",
		transition: "opacity 180ms ease",
		fontFamily: "-apple-system, BlinkMacSystemFont, 'Inter', sans-serif",
	});
	let dismissed = false;
	let timer: ReturnType<typeof setTimeout> | null = null;
	const dismiss = () => {
		if (dismissed) return;
		dismissed = true;
		if (timer) clearTimeout(timer);
		toast.style.opacity = "0";
		setTimeout(() => {
			toast.remove();
			if (region?.childElementCount === 0) region.remove();
		}, 180);
	};
	const closeButton = document.createElement("button");
	closeButton.type = "button";
	closeButton.setAttribute("aria-label", translate("close"));
	const closeSvgNs = "http://www.w3.org/2000/svg";
	const closeSvg = document.createElementNS(closeSvgNs, "svg");
	closeSvg.setAttribute("width", "14");
	closeSvg.setAttribute("height", "14");
	closeSvg.setAttribute("viewBox", "0 0 24 24");
	closeSvg.setAttribute("fill", "none");
	closeSvg.setAttribute("stroke", "currentColor");
	closeSvg.setAttribute("stroke-width", "2");
	closeSvg.setAttribute("stroke-linecap", "round");
	closeSvg.setAttribute("aria-hidden", "true");
	for (const [x1, y1, x2, y2] of [
		["18", "6", "6", "18"],
		["6", "6", "18", "18"],
	]) {
		const line = document.createElementNS(closeSvgNs, "line");
		line.setAttribute("x1", x1);
		line.setAttribute("y1", y1);
		line.setAttribute("x2", x2);
		line.setAttribute("y2", y2);
		closeSvg.appendChild(line);
	}
	closeButton.appendChild(closeSvg);
	Object.assign(closeButton.style, {
		background: "transparent",
		border: "none",
		color: "inherit",
		display: "inline-flex",
		alignItems: "center",
		justifyContent: "center",
		cursor: "pointer",
		padding: "2px",
		flexShrink: "0",
	});
	closeButton.addEventListener("click", dismiss);
	toast.appendChild(closeButton);
	region.appendChild(toast);
	if (level !== "error") {
		const delay = Math.max(1000, duration || 3000);
		const schedule = () => {
			if (timer) clearTimeout(timer);
			timer = setTimeout(dismiss, delay);
		};
		const pause = () => {
			if (timer) {
				clearTimeout(timer);
				timer = null;
			}
		};
		toast.addEventListener("mouseenter", pause);
		toast.addEventListener("mouseleave", schedule);
		toast.addEventListener("focusin", pause);
		toast.addEventListener("focusout", schedule);
		schedule();
	}
}

// Inject the animation keyframes once
if (!document.getElementById("bubble-css")) {
	const style = document.createElement("style");
	style.id = "bubble-css";
	style.textContent = `
    @keyframes bubbleUp {
      0% { opacity: 1; transform: translateY(0) scale(1); }
      60% { opacity: 0.9; transform: translateY(-80px) scale(0.98); }
      100% { opacity: 0; transform: translateY(-150px) scale(0.85); }
    }
    @keyframes bubbleDown {
      0% { opacity: 1; transform: translateY(0) scale(1); }
      60% { opacity: 0.9; transform: translateY(80px) scale(0.98); }
      100% { opacity: 0; transform: translateY(150px) scale(0.85); }
    }
  `;
	document.head.appendChild(style);
}
let pendingLoadDoc: string | null = null;
let initialStateReceived = false;

/**
 * Inject `@import url(...)` lines from a charte's CSS as real <link> tags in
 * document.head. The PageCanvas only reads --charte-* vars inline and drops
 * the @import, so without this the workspace never loads the charte's web
 * fonts — whereas the server-rendered /print route does, causing the two
 * renders to diverge.
 * Dedupes by URL so switching between docs with the same charte is a no-op.
 */
const GOOGLEAPIS_PATHS = new Set(["/css", "/css2"]);
const GOOGLEAPIS_QUERY_KEYS = new Set([
	"family",
	"display",
	"subset",
	"text",
	"effect",
]);

function isAllowedCharteFontUrl(rawUrl: string): boolean {
	const parsed = URL.parse(rawUrl);
	if (parsed?.protocol !== "https:") return false;
	const hostname = parsed.hostname.toLowerCase();
	if (hostname === "fonts.googleapis.com") {
		if (!GOOGLEAPIS_PATHS.has(parsed.pathname)) return false;
		for (const key of parsed.searchParams.keys()) {
			if (!GOOGLEAPIS_QUERY_KEYS.has(key)) return false;
		}
		return true;
	}
	if (hostname === "fonts.bunny.net") {
		return parsed.pathname === "/css";
	}
	return false;
}

const loadedCharteFontUrls = new Set<string>();
export function ensureCharteFonts(charteCss: string): void {
	if (!charteCss) return;
	const imports = charteCss.matchAll(/@import\s+url\(['"]?([^'")]+)['"]?\)/g);
	for (const m of imports) {
		const url = m[1];
		if (!url || loadedCharteFontUrls.has(url) || !isAllowedCharteFontUrl(url))
			continue;
		loadedCharteFontUrls.add(url);
		const link = document.createElement("link");
		link.rel = "stylesheet";
		link.href = url;
		link.crossOrigin = "anonymous";
		link.referrerPolicy = "no-referrer";
		link.setAttribute("data-charte-font", "1");
		document.head.appendChild(link);
	}
}

export function initWs(): void {
	installConnectionChecks();
	if (ws) return;
	connect();
}

const CONNECTION_CHECK_MS = 3000;
const RECONNECT_DELAY_MS = 2000;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let connectionCheck: {
	requestId: string;
	timer: ReturnType<typeof setTimeout>;
} | null = null;
let connectionChecksInstalled = false;

/** A socket can die silently while the page sleeps in the background, so the
 * client asks the server for an answer when it becomes visible again or when
 * the network comes back, and replaces a socket that stays silent. */
function installConnectionChecks(): void {
	if (connectionChecksInstalled || typeof window === "undefined") return;
	connectionChecksInstalled = true;
	document.addEventListener("visibilitychange", () => {
		if (document.visibilityState === "visible") checkConnection();
	});
	window.addEventListener("pageshow", checkConnection);
	window.addEventListener("online", checkConnection);
}

export function checkConnection(): void {
	if (isLinkedReaderPath()) return;
	if (!ws) {
		if (reconnectTimer) {
			clearTimeout(reconnectTimer);
			reconnectTimer = null;
			connect();
		}
		return;
	}
	if (ws.readyState === 2 || ws.readyState === 3) {
		replaceSilentSocket(ws);
		return;
	}
	if (ws.readyState !== 1 || connectionCheck) return;
	const requestId = crypto.randomUUID();
	const socket = ws;
	connectionCheck = {
		requestId,
		timer: setTimeout(() => replaceSilentSocket(socket), CONNECTION_CHECK_MS),
	};
	if (!wsSend({ type: "connection_check", requestId }))
		replaceSilentSocket(socket);
}

function settleConnectionCheck(requestId?: string): void {
	if (!connectionCheck) return;
	if (requestId !== undefined && connectionCheck.requestId !== requestId)
		return;
	clearTimeout(connectionCheck.timer);
	connectionCheck = null;
}

function replaceSilentSocket(socket: WebSocket): void {
	if (ws !== socket) return;
	socket.onopen = null;
	socket.onclose = null;
	socket.onmessage = null;
	socket.onerror = null;
	closeQuietly(socket);
	closeConnection(0);
}

function closeQuietly(socket: WebSocket): void {
	try {
		socket.close();
	} catch {
		return;
	}
}

function connect(): void {
	const protocol = location.protocol === "https:" ? "wss" : "ws";
	const path = browserBasePath()
		? `${browserBasePath()}/ws`
		: import.meta.env.DEV
			? "/ws"
			: "";
	const linkedReader = isLinkedReaderPath();
	const url = `${protocol}://${location.host}${path}${linkedReader ? "?viewer=1" : ""}`;
	reconnectTimer = null;
	ws = new WebSocket(url);
	ws.onopen = handleWsOpen;
	ws.onclose = handleWsClose;
	ws.onerror = () => {};
	ws.onmessage = handleWsMessage;
}

function handleWsOpen(): void {
	pendingLoadDoc = null;
	requestedLoadDocs.clear();
	cancelledLoadDocs.clear();
	backgroundLoadDocs.clear();
	initialStateReceived = false;
	useStore.getState().setConnected(true);
	if (!isLinkedReaderPath()) {
		wsSend({
			type: "workspace_update",
			displayed: useStore.getState().workspaceDocNames,
		});
	}
	flushSettings();
}

function handleWsClose(): void {
	pendingCompose = null;
	closeConnection(RECONNECT_DELAY_MS);
}

function closeConnection(reconnectDelay: number): void {
	for (const settle of pageRequests.values())
		settle({ ok: false, error: translate("hand_placement_not_sent") });
	for (const id of placementRequests.keys())
		settlePlacement(id, {
			ok: false,
			error: translate("hand_placement_not_sent"),
		});
	settleConnectionCheck();
	useStore.getState().setConnected(false);
	useStore.getState().clearStatePatches();
	settleAllAnnotationCreates(
		"The connection closed before the note was saved.",
	);
	ws = null;
	if (reconnectTimer) clearTimeout(reconnectTimer);
	reconnectTimer = setTimeout(connect, reconnectDelay);
}

function handleWsMessage(e: MessageEvent): void {
	let msg: WorkspaceSignal;
	try {
		msg = JSON.parse(e.data) as WorkspaceSignal;
	} catch {
		return;
	}
	applyWorkspaceSignal(msg);
}

function applyWorkspaceSignal(msg: WorkspaceSignal): void {
	switch (msg.type) {
		case "page_change_result":
			pageRequests.get(msg.requestId)?.(msg);
			break;
		case "element_add_result":
			settlePlacement(msg.requestId, msg);
			break;
		case "state":
			applyStateMessage(msg);
			break;
		case "state_pages":
			useStore
				.getState()
				.applyStatePages(
					msg.docName,
					msg.pages,
					msg.documentState,
					(msg.docList ?? []) as DocSummary[],
					msg.pageCount,
				);
			break;
		case "state_patch_result": {
			const failure = msg.ok
				? undefined
				: describeFailure(msg, "state_update_failed");
			useStore.getState().settleStatePatch(msg.requestId, failure);
			if (failure) spawnToast(failure, "error", 4000);
			break;
		}
		case "toast":
			spawnToast(translateToast(msg.key, msg.params), msg.level, msg.duration);
			break;
		case "charte_updated":
			applyCharteUpdated(msg.name, msg.css);
			break;
		case "reload":
			location.reload();
			break;
		case "doc_removed":
			console.log("[ws] doc_removed:", msg.name);
			useStore.setState((state) => ({
				docList: state.docList.filter((doc) => doc.name !== msg.name),
			}));
			useStore
				.getState()
				.closeWorkspaceDocuments([msg.name], { returnToCollection: false });
			break;
		case "doc_pinned":
			useStore.getState().applyDocumentPin(msg.name, msg.pinnedAt);
			break;
		case "linked_document_missing":
			useStore.setState({ missingLinkedDocumentId: msg.documentId });
			break;
		case "doc_renamed":
			applyRenamedDocument(msg);
			break;
		case "charte_removed":
			applyCharteUpdated(msg.name, "");
			break;
		case "assets_changed":
			if (msg.categoryUpdates) {
				const state = useStore.getState();
				state.applyAssetCategoryUpdates(msg.categoryUpdates);
				if (!state.assetsLoaded) void state.loadAssets(true);
			} else {
				void useStore.getState().loadAssets(true);
			}
			break;
		case "collections_changed":
			useStore
				.getState()
				.setCollections((msg.collections ?? []) as Collection[]);
			break;
		case "structured_workspaces_changed":
			useStore.getState().setStructuredWorkspaces(msg.workspaces);
			break;
		case "structured_collection_window":
			useStore.getState().applyStructuredWindow(msg.window);
			break;
		case "collection_cursors":
			useStore.getState().setCollectionCursors(msg.cursors ?? []);
			break;
		case "fit_view":
			if (useStore.getState().workspaceView === "canvas") requestFit();
			break;
		case "activity":
			spawnBubble(translateBubble(msg.key, msg.params), msg.icon);
			break;
		case "ack_messages":
			applyAckMessages(msg.ids as string[]);
			break;
		case "settings":
			applyServerSettings(msg.settings);
			break;
		case "connection_checked":
			settleConnectionCheck(msg.requestId);
			break;
		case "annotations_changed":
			useStore.setState({ pending: msg.annotations as PendingMessage[] });
			break;
		case "annotation_edit_result":
			settleAnnotationEdit(msg.requestId, {
				ok: msg.ok,
				...(msg.ok
					? {}
					: { error: describeFailure(msg, "msg_annotation_not_saved") }),
			});
			break;
		case "annotation_create_result":
			settleAnnotationCreate(msg.requestId, {
				ok: msg.ok,
				...(msg.ok
					? {}
					: { error: describeFailure(msg, "msg_annotation_not_saved") }),
			});
			break;
		default:
			reportUnhandledSignal(msg);
	}
}

function reportUnhandledSignal(msg: never): void {
	console.error("[ws] unhandled server signal", msg);
}

// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
// The state signal handler is the single wire-to-store reconciliation boundary;
// touching several store slices here avoids parallel client orchestration paths.
function applyStateMessage(
	msg: Extract<WorkspaceSignal, { type: "state" }>,
): void {
	const doc = msg.doc as Document | null;
	const docList = (msg.docList ?? []) as DocSummary[];
	if (msg.annotations !== undefined) {
		useStore.setState({ pending: msg.annotations as PendingMessage[] });
	}
	if (msg.collections !== undefined) {
		useStore.getState().setCollections(msg.collections as Collection[]);
	}
	for (const held of msg.structuredWindows ?? [])
		useStore.getState().applyStructuredWindow(held);
	if (msg.structuredWorkspaces !== undefined) {
		useStore.getState().setStructuredWorkspaces(msg.structuredWorkspaces);
	}
	if (msg.collectionCursors !== undefined) {
		useStore.getState().setCollectionCursors(msg.collectionCursors);
	}
	if (msg.charteCss) ensureCharteFonts(msg.charteCss);
	const owner = doc?.meta?.structuredWorkspace;
	if (doc && owner?.role === "item")
		rememberStructuredItem({
			workspaceId: owner.workspaceId,
			collectionId: owner.collectionId,
			documentName: doc.name,
		});
	if (!doc) {
		const restore = !initialStateReceived && !isLinkedReaderPath();
		initialStateReceived = true;
		useStore.setState({ docList });
		if (restore) {
			for (const name of useStore.getState().workspaceDocNames)
				sendBackgroundLoadDoc(name);
		}
		updateWorkspaceHydration();
		return;
	}
	if (msg.documentState !== undefined) {
		useStore
			.getState()
			.setDocumentState(
				doc.name,
				(msg.documentState as DocumentStateClientView | null) ?? null,
			);
	}
	const openingState = msg.addToWorkspace !== false;
	if (!initialStateReceived)
		applyInitialState(doc, docList, msg.charteCss || "");
	else {
		const fillsFocusedPlaceholder =
			useStore.getState().focusedDocName === doc.name &&
			!useStore.getState().docs.has(doc.name);
		const explicitFocus = openingState && pendingLoadDoc === doc.name;
		const cancelledLoad = cancelledLoadDocs.has(doc.name);
		const requestedLoads = openingState
			? (requestedLoadDocs.get(doc.name) ?? 0)
			: 0;
		if (openingState) {
			if (requestedLoads > 1)
				requestedLoadDocs.set(doc.name, requestedLoads - 1);
			else {
				requestedLoadDocs.delete(doc.name);
				cancelledLoadDocs.delete(doc.name);
			}
		}
		const backgroundLoad = openingState && backgroundLoadDocs.delete(doc.name);
		const staleNavigation =
			requestedLoads > 0 &&
			!explicitFocus &&
			Boolean(doc.meta?.structuredWorkspace);
		useStore
			.getState()
			.upsertDoc(
				doc,
				docList,
				msg.charteCss || "",
				cancelledLoad ||
					staleNavigation ||
					(backgroundLoad &&
						!explicitFocus &&
						!useStore.getState().workspaceDocNames.includes(doc.name))
					? false
					: (msg.addToWorkspace ?? true),
				cancelledLoad || staleNavigation || (backgroundLoad && !explicitFocus)
					? false
					: (msg.focus ?? false),
				explicitFocus,
			);
		if (
			fillsFocusedPlaceholder &&
			useStore.getState().workspaceView === "canvas"
		) {
			requestFit({
				docName: doc.name,
				pageIndex: useStore.getState().focusedPageIndex,
			});
		}
	}
	if (pendingCompose && pendingCompose.until < Date.now())
		pendingCompose = null;
	if (
		openingState &&
		pendingCompose?.name === doc.name &&
		pendingCompose.category === doc.category
	) {
		pendingCompose = null;
		useStore.getState().setFocusedDoc(doc.name);
		useStore.getState().setComposerDocName(doc.name);
		requestFit({ docName: doc.name, pageIndex: 0 });
	}
	if (openingState && pendingLoadDoc === doc.name) pendingLoadDoc = null;
	updateWorkspaceHydration();
}

function updateWorkspaceHydration(): void {
	if (!initialStateReceived) return;
	const state = useStore.getState();
	const available = new Set(state.docList.map((document) => document.name));
	for (const workspace of state.structuredWorkspaces) {
		for (const document of [
			...workspace.collectionDocuments,
			...workspace.templateDocuments,
		])
			available.add(document.documentName);
	}
	for (const item of knownStructuredItems(state))
		available.add(item.documentName);
	const expected = state.workspaceDocNames.filter((name) =>
		available.has(name),
	);
	state.setWorkspaceHydrated(expected.every((name) => state.docs.has(name)));
}

function applyRenamedDocument(
	msg: Extract<WorkspaceSignal, { type: "doc_renamed" }>,
): void {
	const doc = msg.doc as Document;
	const docList = (msg.docList ?? []) as DocSummary[];
	if (msg.annotations !== undefined) {
		useStore.setState({ pending: msg.annotations as PendingMessage[] });
	}
	if (msg.collections !== undefined) {
		useStore.getState().setCollections(msg.collections as Collection[]);
	}
	if (msg.structuredWorkspaces !== undefined) {
		useStore.getState().setStructuredWorkspaces(msg.structuredWorkspaces);
	}
	if (msg.collectionCursors !== undefined) {
		useStore.getState().setCollectionCursors(msg.collectionCursors);
	}
	if (msg.charteCss) ensureCharteFonts(msg.charteCss);
	useStore
		.getState()
		.replaceRenamedDoc(
			msg.oldName,
			doc,
			docList,
			msg.charteCss || "",
			msg.documentState,
		);
}

/** The connection's first state never moves the reading: the client keeps
 * its own document, page and scroll, and only refreshes its documents. */
function applyInitialState(
	doc: Document,
	docList: DocSummary[],
	charteCss: string,
): void {
	initialStateReceived = true;
	useStore.getState().upsertDoc(doc, docList, charteCss, false, false);
	for (const name of useStore.getState().workspaceDocNames) {
		if (name !== doc.name) sendBackgroundLoadDoc(name);
	}
}

export function sendBackgroundLoadDoc(
	name: string,
	structuredWorkspace?: StructuredWorkspaceRenderTarget,
): void {
	backgroundLoadDocs.add(name);
	if (!structuredWorkspace) {
		const items = knownStructuredItems(useStore.getState());
		for (const workspace of useStore.getState().structuredWorkspaces) {
			const owned =
				workspace.collectionDocuments.find(
					(index) => index.documentName === name,
				) ??
				items.find(
					(item) =>
						item.workspaceId === workspace.id && item.documentName === name,
				);
			if (
				owned ||
				workspace.templateDocuments.some(
					(template) => template.documentName === name,
				)
			) {
				structuredWorkspace = {
					workspaceId: workspace.id,
					...(owned ? { collectionId: owned.collectionId } : {}),
				};
				break;
			}
		}
	}
	wsSend({
		type: "load_document",
		name,
		...(structuredWorkspace ? { structuredWorkspace } : {}),
	});
}

function applyCharteUpdated(name: string, css: string): void {
	ensureCharteFonts(css);
	const s = useStore.getState();
	const chartesCss = new Map(s.chartesCss);
	for (const [docName, doc] of s.docs) {
		if (doc.meta?.charte === name) chartesCss.set(docName, css);
	}
	useStore.setState({
		chartesCss,
		chartesVersion: s.chartesVersion + 1,
	});
}

function applyAckMessages(idsList: string[]): void {
	const ids = new Set(idsList);
	const s = useStore.getState();
	console.log(
		"[ws] ack_messages received:",
		idsList,
		"pending before:",
		s.pending.length,
		"pending ids:",
		s.pending.map((m) => m.id),
	);
	const filtered = s.pending.filter((m) => !ids.has(m.id));
	if (filtered.length !== s.pending.length) {
		useStore.setState({ pending: filtered });
		console.log("[ws] pending after:", filtered.length);
	} else {
		console.log("[ws] no matching pending found for ack ids");
	}
}

/** The settings file is the source of truth. A patch the user made while the
 *  socket was down is replayed on top so their change survives the snapshot. */
function applyServerSettings(settings: Settings): void {
	setLang(settings.language);
	useStore.getState().applySettings(settings);
	if (pendingSettings) flushSettings();
}

const SETTINGS_FLUSH_MS = 150;
let pendingSettings: Partial<Settings> | null = null;
let settingsFlushTimer: ReturnType<typeof setTimeout> | null = null;

/** Sends the first change immediately so closing the window right after a click
 *  cannot lose it, then coalesces the rest of the burst — the colour picker
 *  emits one event per pointer move, and each reaches the server as a
 *  synchronous read-modify-write of the settings file. A patch made while the
 *  socket was down stays queued until it reopens. */
export function sendSettings(settings: Partial<Settings>): void {
	if (useStore.getState().readOnly) return;
	pendingSettings = { ...pendingSettings, ...settings };
	if (settingsFlushTimer) return;
	flushSettings();
	settingsFlushTimer = setTimeout(() => {
		settingsFlushTimer = null;
		flushSettings();
	}, SETTINGS_FLUSH_MS);
}

function flushSettings(): void {
	const settings = pendingSettings;
	if (!settings) return;
	if (wsSend({ type: "settings_set", settings })) pendingSettings = null;
}

if (typeof window !== "undefined") {
	window.addEventListener("pagehide", flushSettings);
}

/** The identifier is authoritative; a server that sent only a sentence still
 *  gets shown, and a silent failure falls back to the generic wording. */
function describeFailure(
	signal: { message?: LocalizedMessage },
	fallbackKey: TranslationKey,
): string {
	return signal.message
		? translate(signal.message.key, signal.message.params)
		: translate(fallbackKey);
}

export function wsSend(msg: WorkspaceCommand): boolean {
	if (msg.type === "workspace_update" && isLinkedReaderPath()) return true;
	if (ws && ws.readyState === 1) {
		ws.send(JSON.stringify(msg));
		return true;
	}
	return false;
}

function isLinkedReaderPath(): boolean {
	return linkedDocumentId(location.pathname) !== null;
}

export function sendAnnotationCreate(
	annotation: Extract<
		WorkspaceCommand,
		{ type: "annotation_create" }
	>["annotation"],
): Promise<AnnotationCreateOutcome> {
	const requestId = crypto.randomUUID();
	return new Promise((resolve) => {
		const timeout = setTimeout(
			() =>
				settleAnnotationCreate(requestId, {
					ok: false,
					error: "The note could not be confirmed by the server.",
				}),
			10_000,
		);
		annotationCreateRequests.set(requestId, { resolve, timeout });
		if (wsSend({ type: "annotation_create", requestId, annotation })) return;
		settleAnnotationCreate(requestId, {
			ok: false,
			error: "The note could not be sent.",
		});
	});
}

const annotationEditRequests = new Map<
	string,
	{
		resolve: (outcome: AnnotationCreateOutcome) => void;
		timeout: ReturnType<typeof setTimeout>;
	}
>();

/** Asks the server to replace a pending note's text; resolves on its answer. */
export function sendAnnotationEdit(
	id: string,
	text: string,
): Promise<AnnotationCreateOutcome> {
	const requestId = crypto.randomUUID();
	return new Promise((resolve) => {
		const timeout = setTimeout(
			() =>
				settleAnnotationEdit(requestId, {
					ok: false,
					error: "The change could not be confirmed by the server.",
				}),
			10_000,
		);
		annotationEditRequests.set(requestId, { resolve, timeout });
		if (wsSend({ type: "annotation_edit", requestId, id, text })) return;
		settleAnnotationEdit(requestId, {
			ok: false,
			error: "The change could not be sent.",
		});
	});
}

function settleAnnotationEdit(
	requestId: string,
	outcome: AnnotationCreateOutcome,
): void {
	const pending = annotationEditRequests.get(requestId);
	if (!pending) return;
	clearTimeout(pending.timeout);
	annotationEditRequests.delete(requestId);
	pending.resolve(outcome);
}

function settleAnnotationCreate(
	requestId: string,
	outcome: AnnotationCreateOutcome,
): void {
	const pending = annotationCreateRequests.get(requestId);
	if (!pending) return;
	clearTimeout(pending.timeout);
	annotationCreateRequests.delete(requestId);
	pending.resolve(outcome);
}

function settleAllAnnotationCreates(error: string): void {
	for (const requestId of annotationCreateRequests.keys()) {
		settleAnnotationCreate(requestId, { ok: false, error });
	}
	for (const requestId of annotationEditRequests.keys()) {
		settleAnnotationEdit(requestId, { ok: false, error });
	}
}

/** Ask the server for the document a reading link names by its identifier. */
export function sendLoadLinkedDoc(
	documentId: string,
	structuredWorkspace?: {
		workspaceId: string;
		collectionId?: string;
	},
): boolean {
	if (useStore.getState().missingLinkedDocumentId === documentId)
		useStore.setState({ missingLinkedDocumentId: null });
	return wsSend({
		type: "load_linked_document",
		documentId,
		...(structuredWorkspace ? { structuredWorkspace } : {}),
	});
}

export function sendLoadDoc(
	name: string,
	structuredWorkspace?: {
		workspaceId: string;
		collectionId?: string;
	},
): boolean {
	backgroundLoadDocs.delete(name);
	cancelledLoadDocs.delete(name);
	pendingLoadDoc = name;
	requestedLoadDocs.set(name, (requestedLoadDocs.get(name) ?? 0) + 1);
	const sent = wsSend({ type: "load_document", name, structuredWorkspace });
	if (!sent) {
		pendingLoadDoc = null;
		const remaining = (requestedLoadDocs.get(name) ?? 1) - 1;
		if (remaining > 0) requestedLoadDocs.set(name, remaining);
		else requestedLoadDocs.delete(name);
	}
	return sent;
}

/** Closing a navigation context also cancels its in-flight explicit opening.
 * Keep a marker until the reply arrives: it may update the cache, never reopen. */
export function cancelDocumentLoads(
	names: Set<string>,
	closesAll: boolean,
): void {
	for (const name of requestedLoadDocs.keys()) {
		if (names.has(name) || closesAll) {
			cancelledLoadDocs.add(name);
			if (pendingLoadDoc === name) pendingLoadDoc = null;
		}
	}
}

export function clearActivityBubbles(): void {
	for (const bubble of document.querySelectorAll("[data-maket-activity]")) {
		bubble.remove();
	}
}

export function sendDeleteDoc(name: string): void {
	wsSend({ type: "delete_document", name });
}

export function sendRenameDoc(name: string, newName: string): void {
	wsSend({ type: "rename_document", name, newName });
}

export function sendRenameStructuredWorkspace(
	workspaceId: string,
	newName: string,
	expectedRevision: number,
): void {
	wsSend({
		type: "rename_structured_workspace",
		workspaceId,
		newName,
		expectedRevision,
	});
}

export function sendDeleteStructuredWorkspace(workspaceId: string): void {
	wsSend({ type: "delete_structured_workspace", workspaceId });
}

/** Start a new query of a collection window: the server answers every client
 * with the window's first batch. */
export function sendStructuredCollectionQuery(
	workspaceId: string,
	collectionId: string,
	text: string,
): void {
	wsSend({
		type: "structured_collection_query",
		workspaceId,
		collectionId,
		...(text.trim() ? { text: text.trim() } : {}),
	});
}

/** Extend a collection window with the batch after its `next` cursor. */
export function sendStructuredCollectionMore(
	workspaceId: string,
	collectionId: string,
	cursor: string,
): void {
	wsSend({
		type: "structured_collection_query",
		workspaceId,
		collectionId,
		cursor,
	});
}

export function sendDuplicateDoc(name: string, newName: string): void {
	wsSend({ type: "duplicate_document", name, newName });
}

export function sendLockDoc(name: string, locked: boolean): void {
	wsSend({ type: "lock_document", name, locked });
}

export function sendPinDoc(name: string, pinned: boolean): void {
	wsSend({ type: "pin_document", name, pinned });
}
