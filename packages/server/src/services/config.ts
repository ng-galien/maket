/**
 * config — resolved paths and constants for the server.
 *
 * Pure factory: reads env + homedir from injected dependencies so tests can
 * drive it without touching `process.env`. `ensureDirs()` is a separate
 * side-effecting helper so the factory itself is pure.
 */

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir as osHomedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SETTINGS_FILE } from "@maket/shared";
import { parseTrustedOrigins } from "../lib/local-origin.js";

export interface Config {
	/** Detect compiled binary mode — false in Node.js mode. */
	COMPILED: boolean;
	/** Running from an extracted mcpb bundle (no `packages/` tree present). */
	PACKAGED: boolean;
	/** Directory where public/ and package assets live. */
	PACKAGE_DIR: string;
	/** User data root (writable, persists). */
	DATA_DIR: string;
	/** Read-only public/ assets directory. */
	PUBLIC_DIR: string;
	/** Read-only directory of the built MCP Apps views (the Maket reader). */
	MCP_VIEWS_DIR: string;
	/** Writable user-asset directory. */
	ASSETS_DIR: string;
	/** Writable documents directory (exported files). */
	DOCS_DIR: string;
	/** Writable exports directory. */
	EXPORTS_DIR: string;
	/** SQLite database path, used when STORE is SQLite. */
	DB_PATH: string;
	/** The Store the server composes on. */
	STORE: StoreConfig;
	/** HTTP/WS port. */
	PORT: number;
	/** HTTP/WS bind address. Defaults to 127.0.0.1; set MAKET_BIND_HOST=0.0.0.0
	 *  only if you intentionally want to expose Maket on the LAN. */
	HOST: string;
	/** Explicit HTTPS reverse-proxy origins; empty keeps loopback-only access. */
	TRUSTED_ORIGINS: string[];
	/** Browser URL prefix when a gateway strips it before forwarding to Maket. */
	BASE_PATH: string;
	/** Application name shown in UI. */
	APP_TITLE: string;
	/** Application subtitle shown in UI (may be empty). */
	APP_SUBTITLE: string;
	/** Release version advertised to MCP clients. */
	VERSION: string;
	/** User-level settings file. Anchored to the home directory, never to
	 *  DATA_DIR, so panel preferences survive a workspace switch. */
	SETTINGS_PATH: string;
	/** How many documents the server keeps in memory, besides those a
	 *  modification, an exclusive operation or a broadcast holds. */
	DOCUMENT_CACHE_SIZE: number;
}

/** SQLite on a file, or PostgreSQL for one named tenant. */
export type StoreConfig =
	| { kind: "sqlite"; path: string }
	| { kind: "postgres"; url: string; tenant: string };

export interface ConfigInputs {
	env?: Record<string, string | undefined>;
	homedir?: () => string;
	/** Read-only runtime assets root. Electron supplies process.resourcesPath. */
	packageDir?: string;
	/** Explicit packaged-runtime marker for hosts that embed the server. */
	packaged?: boolean;
}

const DEFAULT_PORT = 24842;
export const DEFAULT_DOCUMENT_CACHE_SIZE = 64;

export function createConfig(inputs: ConfigInputs = {}): Config {
	const env = inputs.env ?? process.env;
	const homedir = inputs.homedir ?? osHomedir;

	const __dirname = dirname(fileURLToPath(import.meta.url));
	const projectRoot = resolve(__dirname, "../../../..");
	const COMPILED = false;
	const PACKAGED =
		inputs.packaged ??
		(!COMPILED && !existsSync(join(projectRoot, "packages")));

	const PACKAGE_DIR =
		inputs.packageDir ??
		(COMPILED ? dirname(process.execPath) : PACKAGED ? __dirname : projectRoot);

	const postgres = readPostgresStore(env);
	const explicitData = env.MAKET_DATA_DIR;
	if (postgres && !explicitData)
		throw new Error(
			"MAKET_DATA_DIR is required when the server runs on PostgreSQL (MAKET_POSTGRES_URL).",
		);
	const DATA_DIR = explicitData ? explicitData : join(homedir(), ".maket");

	const PUBLIC_DIR = env.MAKET_PUBLIC_DIR || join(PACKAGE_DIR, "public");
	const MCP_VIEWS_DIR =
		env.MAKET_MCP_VIEWS_DIR || join(PACKAGE_DIR, "mcp-views");
	const ASSETS_DIR = join(DATA_DIR, "assets");
	const DOCS_DIR = join(DATA_DIR, "documents");
	const EXPORTS_DIR = join(DATA_DIR, "exports");
	const DB_PATH = env.MAKET_DB || join(DATA_DIR, "documents.db");
	const STORE: StoreConfig = postgres ?? { kind: "sqlite", path: DB_PATH };

	const portRaw = env.MAKET_PORT;
	const PORT = portRaw ? Number(portRaw) : DEFAULT_PORT;
	const HOST = env.MAKET_BIND_HOST || "127.0.0.1";
	const TRUSTED_ORIGINS = parseTrustedOrigins(env.MAKET_TRUSTED_ORIGINS);
	const BASE_PATH = env.MAKET_BASE_PATH || "";
	if (BASE_PATH && !/^\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+$/.test(BASE_PATH)) {
		throw new Error(
			"MAKET_BASE_PATH must be a slash-prefixed path without a trailing slash",
		);
	}

	const APP_TITLE = env.MAKET_TITLE || "Maket";
	const APP_SUBTITLE = env.MAKET_SUBTITLE || "";

	const VERSION = readManifestVersion(PACKAGE_DIR);

	const SETTINGS_PATH =
		env.MAKET_SETTINGS_FILE ||
		(postgres
			? join(DATA_DIR, SETTINGS_FILE)
			: join(homedir(), ".maket", SETTINGS_FILE));
	const DOCUMENT_CACHE_SIZE = parseDocumentCacheSize(
		env.MAKET_DOCUMENT_CACHE_SIZE,
	);

	return {
		COMPILED,
		PACKAGED,
		PACKAGE_DIR,
		DATA_DIR,
		PUBLIC_DIR,
		MCP_VIEWS_DIR,
		ASSETS_DIR,
		DOCS_DIR,
		EXPORTS_DIR,
		DB_PATH,
		STORE,
		PORT,
		HOST,
		TRUSTED_ORIGINS,
		BASE_PATH,
		APP_TITLE,
		APP_SUBTITLE,
		VERSION,
		SETTINGS_PATH,
		DOCUMENT_CACHE_SIZE,
	};
}

const TENANT_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** The PostgreSQL Store the environment asks for, or null for SQLite. */
function readPostgresStore(
	env: Record<string, string | undefined>,
): StoreConfig | null {
	const url = env.MAKET_POSTGRES_URL || "";
	const tenant = env.MAKET_TENANT || "";
	if (!url && !tenant) return null;
	if (!url)
		throw new Error(
			"MAKET_TENANT is set without MAKET_POSTGRES_URL; set both to run on PostgreSQL, or neither to run on SQLite.",
		);
	if (!tenant)
		throw new Error(
			"MAKET_POSTGRES_URL is set without MAKET_TENANT; set both to run on PostgreSQL, or neither to run on SQLite.",
		);
	if (env.MAKET_DB)
		throw new Error(
			"MAKET_DB names a SQLite file while MAKET_POSTGRES_URL asks for PostgreSQL; set only one of them.",
		);
	if (!TENANT_NAME.test(tenant))
		throw new Error(
			"MAKET_TENANT must be 1 to 63 lowercase letters, digits or hyphens, starting with a letter or a digit.",
		);
	return { kind: "postgres", url, tenant };
}

function parseDocumentCacheSize(raw: string | undefined): number {
	if (raw === undefined || raw === "") return DEFAULT_DOCUMENT_CACHE_SIZE;
	const size = Number(raw);
	if (!/^\d+$/.test(raw.trim()) || !Number.isSafeInteger(size) || size < 1) {
		throw new Error(
			"MAKET_DOCUMENT_CACHE_SIZE must be a whole number of documents, at least 1",
		);
	}
	return size;
}

/** manifest.json ships next to public/ in every distribution and is version-checked. */
function readManifestVersion(packageDir: string): string {
	try {
		const { version } = JSON.parse(
			readFileSync(join(packageDir, "manifest.json"), "utf-8"),
		) as { version?: string };
		return version || "unknown";
	} catch {
		return "unknown";
	}
}

/** Create writable directories on disk. Safe to call multiple times. */
export function ensureDirs(cfg: Config): void {
	for (const d of [cfg.ASSETS_DIR, cfg.DOCS_DIR, cfg.EXPORTS_DIR]) {
		if (!existsSync(d)) mkdirSync(d, { recursive: true });
	}
}

/** Load .env file from the project root if present (Node 22+ built-in). */
export function loadEnvFile(projectRoot?: string): void {
	const __dirname = dirname(fileURLToPath(import.meta.url));
	const root = projectRoot ?? resolve(__dirname, "../../../..");
	const envPath = join(root, ".env");
	if (existsSync(envPath)) {
		try {
			process.loadEnvFile(envPath);
		} catch {}
	}
}
