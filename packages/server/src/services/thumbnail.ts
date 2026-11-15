/**
 * thumbnail — server-side PNG snapshot of a document's page.
 *
 * Renders via the shared `browserPool`: load the page HTML (with the
 * charte CSS injected and asset URIs inlined) into a puppeteer page
 * sized to the canvas pixel dimensions, screenshot, return a PNG
 * Buffer. A small in-memory LRU keyed on `${id}-${updatedAt}-${w}`
 * short-circuits repeat renders; callers invalidate automatically by
 * passing a fresh `updatedAt` once the doc changes.
 *
 * Deps: `documents` (charte CSS resolution), `config` (assets dir),
 * `assets` (mime-from-ext for the image inliner), `browserPool`
 * (puppeteer access). `opts` exists for test overrides only.
 */

import type { Document } from "@maket/store";
import { measureAutoPageHeights } from "../lib/auto-page-height.js";
import { inlineImages } from "../lib/image-inline.js";
import { installNetworkGuard } from "../lib/page-network-guard.js";
import { waitForPageStable } from "../lib/page-stable-wait.js";
import { buildRenderSurfaceHtml } from "../lib/render-surface-html.js";
import type { AssetsService } from "./assets.js";
import type { BrowserPool } from "./browser-pool.js";
import type { Config } from "./config.js";
import {
	renderDocumentSettled,
	type SettlingDocumentRenderer,
} from "./document-renderer.js";
import type { Documents } from "./documents.js";

export interface ThumbnailRenderOptions {
	/** 0-based page index. Defaults to 0 (first page). */
	page?: number;
	/** Target width in CSS pixels. Defaults to 400. Height follows the
	 * canvas aspect ratio. */
	widthPx?: number;
	/** Cache-key material. When the doc changes the caller should pass a
	 * fresh value (e.g. `documents`'s `updatedAt`); identical keys hit the
	 * in-memory cache. */
	updatedAt?: string;
}

export interface ThumbnailService {
	/** Render page `page` of `doc` to a PNG Buffer. Empty pages render as a
	 * blank canvas at the doc's background — only a missing page index throws. */
	render(doc: Document, opts?: ThumbnailRenderOptions): Promise<Buffer>;
	/** Drop every cached PNG for a given doc id. */
	invalidate(docId: string): void;
	/** Current cache size — exposed for tests and diagnostics. */
	cacheSize(): number;
}

export interface ThumbnailDeps {
	documents: Documents;
	config: Config;
	assets: AssetsService;
	browserPool: BrowserPool;
	documentRenderer?: SettlingDocumentRenderer;
}

export interface ThumbnailOptions {
	/** Max entries retained in the in-memory LRU (FIFO eviction when full). */
	maxCacheEntries?: number;
	/** Override for the composed HTML → PNG step — used by tests so no real
	 * puppeteer launch is required. Receives the fully-inlined HTML and the
	 * viewport dimensions, returns the raw PNG Buffer. */
	snapshot?: (
		html: string,
		viewport: { width: number; height: number; deviceScaleFactor: number },
		browserPool: BrowserPool,
	) => Promise<Buffer>;
}

const DEFAULT_WIDTH_PX = 400;
const DEFAULT_CACHE_ENTRIES = 64;
const DEVICE_SCALE_FACTOR = 2; // retina-quality thumbs
const MM_TO_PX = 96 / 25.4; // CSS px per mm at 96 DPI

// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
// Export `defaultSnapshot`: orchestrates docs, assets, and headless render for a binary output.
async function defaultSnapshot(
	html: string,
	viewport: { width: number; height: number; deviceScaleFactor: number },
	browserPool: BrowserPool,
): Promise<Buffer> {
	const browser = await browserPool.get();
	const page = await browser.newPage();
	try {
		await installNetworkGuard(page, "offline");
		await page.setViewport(viewport);
		await page.setContent(html, { waitUntil: "load" });
		await waitForPageStable(page);
		if (html.includes('data-maket-auto-height="true"')) {
			const [height] = await measureAutoPageHeights(page);
			viewport = { ...viewport, height: height ?? 1 };
			await page.setViewport(viewport);
		}
		const png = await page.screenshot({
			type: "png",
			clip: { x: 0, y: 0, width: viewport.width, height: viewport.height },
			omitBackground: false,
		});
		return Buffer.from(png);
	} finally {
		await page.close();
	}
}

// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
// Thumbnail render coordinates cache, charte CSS, image inlining, and headless snapshot.
async function renderThumbnailDocument(ctx: {
	doc: Document;
	renderOpts: { page?: number; widthPx?: number; updatedAt?: string };
	documents: Documents;
	documentRenderer: SettlingDocumentRenderer;
	config: Config;
	assets: AssetsService;
	browserPool: BrowserPool;
	snapshot: typeof defaultSnapshot;
	cache: Map<string, Buffer>;
	remember: (key: string, buf: Buffer) => void;
}): Promise<Buffer> {
	const {
		doc,
		renderOpts,
		documents,
		documentRenderer,
		config,
		assets,
		browserPool,
		snapshot,
		cache,
		remember,
	} = ctx;
	const page = Math.max(0, Math.floor(renderOpts.page ?? 0));
	const widthPx = Math.max(
		60,
		Math.min(2000, Math.floor(renderOpts.widthPx ?? DEFAULT_WIDTH_PX)),
	);
	const key = `${doc.id}::${renderOpts.updatedAt ?? "-"}::${page}::${widthPx}`;
	const cached = cache.get(key);
	if (cached) {
		cache.delete(key);
		cache.set(key, cached);
		return cached;
	}

	const renderedDoc = await renderDocumentSettled(documentRenderer, doc);
	const pageObj = renderedDoc.pages[page];
	if (!pageObj)
		throw new Error(`Document "${doc.name}" has no page ${page + 1}`);

	const charteCss = await documents.charteCss(renderedDoc);
	const inlined = await inlineImages(pageObj.html ?? "", {
		assetsDir: config.ASSETS_DIR,
		pageMm: {
			w: renderedDoc.canvas.w,
			h:
				renderedDoc.canvas.format === "AUTO" ? undefined : renderedDoc.canvas.h,
		},
		dpi: 96,
		mimeFromExt: (p) => assets.mimeFromExt(p),
	});

	const canvasPxW = Math.round(renderedDoc.canvas.w * MM_TO_PX);
	const pxH = Math.round(
		(renderedDoc.canvas.h / renderedDoc.canvas.w) * widthPx,
	);
	const scale = widthPx / canvasPxW;
	const scaledHtml = buildRenderSurfaceHtml({
		canvas: renderedDoc.canvas,
		pageHtmls: [inlined],
		charteCss,
		surface: { kind: "thumbnail", scale },
	});

	const buf = await snapshot(
		scaledHtml,
		{
			width: widthPx,
			height: renderedDoc.canvas.format === "AUTO" ? 900 : pxH,
			deviceScaleFactor: DEVICE_SCALE_FACTOR,
		},
		browserPool,
	);
	remember(key, buf);
	return buf;
}

export function createThumbnailService(
	deps: ThumbnailDeps,
	opts: ThumbnailOptions = {},
): ThumbnailService {
	const { documents, config, assets, browserPool } = deps;
	const documentRenderer = deps.documentRenderer ?? {
		render: async (doc: Document) => doc,
	};
	const maxEntries = opts.maxCacheEntries ?? DEFAULT_CACHE_ENTRIES;
	const snapshot = opts.snapshot ?? defaultSnapshot;

	const cache = new Map<string, Buffer>();

	function remember(key: string, buf: Buffer): void {
		if (cache.has(key)) cache.delete(key);
		cache.set(key, buf);
		while (cache.size > maxEntries) {
			const oldestKey = cache.keys().next().value;
			if (oldestKey === undefined) break;
			cache.delete(oldestKey);
		}
	}

	return {
		async render(doc, renderOpts = {}) {
			return renderThumbnailDocument({
				doc,
				renderOpts,
				documents,
				documentRenderer,
				config,
				assets,
				browserPool,
				snapshot,
				cache,
				remember,
			});
		},

		invalidate(docId) {
			const prefix = `${docId}::`;
			for (const key of [...cache.keys()]) {
				if (key.startsWith(prefix)) cache.delete(key);
			}
		},

		cacheSize() {
			return cache.size;
		},
	};
}
