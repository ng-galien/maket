/**
 * assets routes — static serving + thumb/preview variants + metadata listing +
 * upload. Background optimization runs after writes via `assets.optimize`.
 */

import {
	createReadStream,
	existsSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
// SQLite `assets` table is the single source of truth for image metadata.
// The legacy `${ASSETS_DIR}/metadata.json` sidecar was append-only and never
// read at runtime — removed.
import { extname, join, resolve, sep } from "node:path";
import type { AssetsListResponse, UploadResponse } from "@maket/shared";
import type { Store } from "@maket/store";
import type { Request, Response } from "express";
import express, { Router as createRouter, type Router } from "express";
import { BodyTooLargeError, readBoundedBody } from "../lib/bounded-body.js";
import { rasterizeSvg } from "../lib/svg-rasterize.js";
import type { Activity } from "../services/activity.js";
import {
	type AssetsService,
	assetThumbnailFilename,
	validateSvgBuffer,
} from "../services/assets.js";
import type { Bus } from "../services/bus.js";
import type { Config } from "../services/config.js";

// Single image cap. ~32 MB lets a high-res photo through; well below "fill
// the disk" or "fill the heap" territory.
const MAX_UPLOAD_BYTES = 32 * 1024 * 1024;

export interface AssetsRouterDeps {
	config: Config;
	store: Store;
	bus: Bus;
	assets: AssetsService;
	/** Holds the library while an upload is optimized after its response. */
	activity?: Activity;
}

const ALLOWED_IMG_EXTS = new Set([
	".png",
	".jpg",
	".jpeg",
	".svg",
	".webp",
	".gif",
]);

const RESERVED_NAMES = new Set(["thumbs"]);

const VARIANTS: Record<
	string,
	{ maxPx: number; quality: number; subdir: string }
> = {
	thumb: { maxPx: 400, quality: 75, subdir: "thumbs" },
	preview: { maxPx: 2000, quality: 85, subdir: "preview" },
};

const log = (...a: unknown[]) =>
	process.stderr.write(`${a.map(String).join(" ")}\n`);

const SVG_SECURITY_CSP =
	"default-src 'none'; style-src 'unsafe-inline'; sandbox";

function setSvgSecurityHeaders(res: Response, filePath: string): void {
	if (extname(filePath).toLowerCase() !== ".svg") return;
	res.setHeader("X-Content-Type-Options", "nosniff");
	res.setHeader("Content-Security-Policy", SVG_SECURITY_CSP);
}

export function createAssetsRouter({
	config,
	store,
	bus,
	assets,
	activity,
}: AssetsRouterDeps): Router {
	const router = createRouter();
	const { ASSETS_DIR } = config;

	router.get("/assets/thumb/:file", (req, res) =>
		handleAssetVariant(req, res, ASSETS_DIR, "thumb"),
	);
	router.get("/assets/preview/:file", (req, res) =>
		handleAssetVariant(req, res, ASSETS_DIR, "preview"),
	);

	router.use(
		"/assets",
		express.static(ASSETS_DIR, {
			maxAge: 0,
			etag: true,
			setHeaders: (res, filePath) =>
				setSvgSecurityHeaders(res as Response, filePath),
		}),
	);

	router.get(
		"/api/assets",
		async (_req, res) => await listAssets(res, store, assets),
	);
	router.post("/api/upload", parseUploadJson, (req, res) =>
		handleUpload(req, res, { assets, bus, activity }),
	);

	return router;
}

const uploadJsonParser = express.json({ limit: MAX_UPLOAD_BYTES });

function parseUploadJson(
	req: Request,
	res: Response<UploadResponse>,
	next: import("express").NextFunction,
): void {
	if (req.body !== undefined) {
		next();
		return;
	}
	if (!req.is("application/json")) {
		next();
		return;
	}
	uploadJsonParser(req, res, (error?: unknown) => {
		if (!error) {
			next();
			return;
		}
		if (
			typeof error === "object" &&
			error !== null &&
			"type" in error &&
			error.type === "entity.too.large"
		) {
			res
				.status(413)
				.json({ error: `Request body exceeds ${MAX_UPLOAD_BYTES} bytes` });
			return;
		}
		res.status(400).json({ error: "Invalid JSON" });
	});
}

async function handleAssetVariant(
	req: Request,
	res: Response,
	assetsDir: string,
	variant: "thumb" | "preview",
): Promise<void> {
	const { file } = req.params as { file: string };
	const original = resolve(join(assetsDir, file));
	if (!original.startsWith(resolve(assetsDir) + sep)) {
		res.status(400).end();
		return;
	}
	if (!existsSync(original)) {
		res.status(404).end();
		return;
	}
	const cfg = VARIANTS[variant];
	if (!cfg) {
		res.status(400).end();
		return;
	}
	await sendAssetVariant(res, original, file, variant, assetsDir, cfg);
}

async function sendAssetVariant(
	res: Response,
	original: string,
	file: string,
	variant: string,
	assetsDir: string,
	cfg: { maxPx: number; quality: number; subdir: string },
): Promise<void> {
	const cacheDir = join(assetsDir, cfg.subdir);
	const isSvg = extname(file).toLowerCase() === ".svg";
	const contentType = isSvg ? "image/png" : "image/jpeg";
	const cached = join(
		cacheDir,
		variant === "thumb"
			? assetThumbnailFilename(file)
			: file.replace(/\.[^.]+$/, isSvg ? ".png" : ".jpg"),
	);
	if (existsSync(cached)) {
		sendCachedAsset(res, cached, contentType);
		return;
	}
	try {
		const buf = await renderVariantBuffer(
			original,
			cfg.maxPx,
			cfg.quality,
			isSvg,
		);
		if (!buf) {
			sendCachedAsset(res, original, "");
			return;
		}
		if (!existsSync(cacheDir)) mkdirSync(cacheDir, { recursive: true });
		writeFileSync(cached, buf);
		sendCachedAsset(res, cached, contentType);
	} catch (err: any) {
		log(`[variant] ${variant}/${file} failed: ${err.message}`);
		setSvgSecurityHeaders(res, original);
		res.sendFile(original);
	}
}

function sendCachedAsset(
	res: Response,
	file: string,
	contentType: string,
): void {
	res.type(contentType || file);
	setSvgSecurityHeaders(res, file);
	res.setHeader("Cache-Control", "public, max-age=86400");
	const stream = createReadStream(resolve(file));
	stream.on("error", (error) => {
		if (!res.headersSent) {
			res.status(500).end();
			return;
		}
		res.destroy(error);
	});
	stream.pipe(res);
}

async function renderVariantBuffer(
	original: string,
	maxPx: number,
	quality: number,
	isSvg: boolean,
): Promise<Buffer | null> {
	if (isSvg) return rasterizeSvg(readFileSync(original), maxPx);
	const { Jimp } = await import("jimp");
	const image = await Jimp.read(original);
	if (image.width <= maxPx && image.height <= maxPx) return null;
	image.scaleToFit({ w: maxPx, h: maxPx });
	return Buffer.from(await image.getBuffer("image/jpeg", { quality }));
}

async function listAssets(
	res: Response<AssetsListResponse>,
	store: Store,
	assets: AssetsService,
): Promise<void> {
	const files = assets.listFilenames();
	const dbAssets = await store.loadAllAssets();
	const images = files.map((f) => {
		const meta = dbAssets.find((a) => a.filename === f);
		return meta ? { file: f, ...meta } : { file: f };
	});
	res.json({ images });
}

async function handleUpload(
	req: Request,
	res: Response<UploadResponse>,
	{
		assets,
		bus,
		activity,
	}: Pick<AssetsRouterDeps, "assets" | "bus" | "activity">,
): Promise<void> {
	try {
		const upload = await readUpload(req, res);
		if (!upload) return;
		const invalid =
			validateUploadName(upload.cleanName) ??
			validateUploadContent(upload.cleanName, upload.buf);
		if (invalid) {
			res.status(400).json({ error: invalid });
			return;
		}
		const replaced = assets.exists(upload.cleanName);
		await assets.importBuffer(upload.buf, upload.cleanName, true);
		const release = activity?.hold();
		setTimeout(() => {
			// biome-ignore lint/complexity/noVoid: optimize catches its errors and answers null
			void assets.optimize(upload.cleanName).finally(() => release?.());
		}, 0);
		await bus.emit("assets:changed", {});
		log(
			`${replaced ? "Replaced" : "Uploaded"}: ${upload.cleanName} (${upload.buf.length} bytes)`,
		);
		res.json({ ok: true, file: upload.cleanName, replaced });
	} catch (e: any) {
		res.status(500).json({ error: e.message });
	}
}

async function readUpload(
	req: Request,
	res: Response<UploadResponse>,
): Promise<{ cleanName: string; buf: Buffer } | null> {
	const contentType = req.headers["content-type"] || "";
	if (contentType.includes("multipart/form-data"))
		return readMultipartUpload(req, res, contentType);
	return readJsonUpload(req, res);
}

async function readBoundedUploadBody(
	req: Request,
	res: Response<UploadResponse>,
): Promise<Buffer | null> {
	try {
		return await readBoundedBody(req, MAX_UPLOAD_BYTES);
	} catch (e) {
		if (e instanceof BodyTooLargeError) {
			res.status(413).json({ error: e.message });
			return null;
		}
		throw e;
	}
}

async function readMultipartUpload(
	req: Request,
	res: Response<UploadResponse>,
	contentType: string,
): Promise<{ cleanName: string; buf: Buffer } | null> {
	const body = await readBoundedUploadBody(req, res);
	if (!body) return null;
	const boundary = contentType.split("boundary=")[1];
	if (!boundary) {
		res.status(400).json({ error: "Missing boundary" });
		return null;
	}
	return parseMultipartUpload(body, boundary, res);
}

function parseMultipartUpload(
	body: Buffer,
	boundary: string,
	res: Response<UploadResponse>,
): { cleanName: string; buf: Buffer } | null {
	const partSep = `--${boundary}`;
	const parts = body
		.toString("latin1")
		.split(partSep)
		.filter((p) => p.includes("Content-Disposition"));
	if (parts.length === 0) {
		res.status(400).json({ error: "No file in upload" });
		return null;
	}
	const part = parts[0];
	if (!part) {
		res.status(400).json({ error: "No file part" });
		return null;
	}
	return parseMultipartPart(body, part, partSep, res);
}

// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
// HTTP handler `parseMultipartPart`: request/response adapter over services, not envied domain logic.
function parseMultipartPart(
	body: Buffer,
	part: string,
	partSep: string,
	res: Response<UploadResponse>,
): { cleanName: string; buf: Buffer } | null {
	const headerEnd = part.indexOf("\r\n\r\n");
	if (headerEnd === -1) {
		res.status(400).json({ error: "Malformed multipart" });
		return null;
	}
	const filenameMatch = part.slice(0, headerEnd).match(/filename="([^"]+)"/);
	if (!filenameMatch?.[1]) {
		res.status(400).json({ error: "No filename in upload" });
		return null;
	}
	const cleanName = filenameMatch[1].replace(/[^a-zA-Z0-9._-]/g, "_");
	const bodyOffset = body.indexOf("\r\n\r\n", body.indexOf(partSep)) + 4;
	const nextBoundary = body.indexOf(Buffer.from(`\r\n${partSep}`), bodyOffset);
	return { cleanName, buf: body.subarray(bodyOffset, nextBoundary) };
}

async function readJsonUpload(
	req: Request,
	res: Response<UploadResponse>,
): Promise<{ cleanName: string; buf: Buffer } | null> {
	const jsonBody = req.body as unknown;
	if (
		!jsonBody ||
		typeof jsonBody !== "object" ||
		Array.isArray(jsonBody) ||
		typeof (jsonBody as Record<string, unknown>).filename !== "string" ||
		typeof (jsonBody as Record<string, unknown>).data !== "string"
	) {
		res.status(400).json({ error: "filename and data required" });
		return null;
	}
	const { filename, data } = jsonBody as { filename: string; data: string };
	return {
		cleanName: filename.replace(/[^a-zA-Z0-9._-]/g, "_"),
		buf: Buffer.from(data, "base64"),
	};
}

function validateUploadName(cleanName: string): string | null {
	const ext = extname(cleanName).toLowerCase();
	if (!ALLOWED_IMG_EXTS.has(ext)) return `Extension "${ext}" not allowed`;
	if (RESERVED_NAMES.has(cleanName.toLowerCase())) return "Reserved filename";
	return null;
}

function validateUploadContent(cleanName: string, buf: Buffer): string | null {
	if (extname(cleanName).toLowerCase() !== ".svg") return null;
	const check = validateSvgBuffer(buf);
	return check.valid ? null : (check.reason ?? "Invalid SVG");
}
