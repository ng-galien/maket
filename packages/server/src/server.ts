import {
	existsSync,
	mkdirSync,
	readFileSync,
	watch,
	writeFileSync,
} from "node:fs";
import type { Server as HttpServer, IncomingMessage } from "node:http";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import type {
	Settings,
	SettingsSignal,
	WorkspaceStateSignal,
} from "@maket/shared";
import { createCollectionValidator } from "@maket/shared";
import type { Store } from "@maket/store";
import type { AwilixContainer } from "awilix";
import express, {
	type Express,
	type NextFunction,
	type Request,
	type Response,
} from "express";
import { type RawData, type WebSocket, WebSocketServer } from "ws";
import {
	type BootstrapInputs,
	createProcessContainer,
	type LibraryStorage,
	openLibraryStorage,
	registerLibraryServices,
	type ServerOrigin,
} from "./bootstrap.js";
import { assertActivityContract } from "./core/activity-contract.js";
import type { ToolHandler } from "./core/container.js";
import { registerToolPacks } from "./core/tool-pack-registry.js";
import {
	hostTenant,
	isAllowedRequestOrigin,
	tenantHostname,
} from "./lib/local-origin.js";
import { mountRoutes } from "./routes/index.js";
import { registerServerEvents } from "./server-events.js";
import type { Activity } from "./services/activity.js";
import type { Annotations } from "./services/annotations.js";
import type { AssetsService } from "./services/assets.js";
import type { Bus } from "./services/bus.js";
import type { CollectionCursors } from "./services/collection-cursor.js";
import type { Collections } from "./services/collections.js";
import type { Config } from "./services/config.js";
import {
	createConfig,
	ensureDirs,
	libraryConfig,
	loadEnvFile,
} from "./services/config.js";
import type { DocumentRenderer } from "./services/document-renderer.js";
import type { Documents } from "./services/documents.js";
import type { ItemWindows } from "./services/item-windows.js";
import type { MermaidDiagrams } from "./services/mermaid-diagrams.js";
import type { SettingsService } from "./services/settings.js";
import { readSettingsFile } from "./services/settings.js";
import type { StructuredWorkspaces } from "./services/structured-workspaces.js";
import type { WorkspaceCommandHandler } from "./services/ws-handler/index.js";
import type { WsLike, WsRegistry } from "./services/ws-registry.js";
import { createTenants, type LibraryRuntime, type Tenants } from "./tenants.js";
import { assetsPack } from "./tools/assets.js";
import { canvasPack } from "./tools/canvas.js";
import { chartesPack } from "./tools/chartes.js";
import { collectionsPack } from "./tools/collections.js";
import { documentsPack } from "./tools/documents.js";
import { gmailPack } from "./tools/gmail.js";
import { htmlPack } from "./tools/html.js";
import { learnPack } from "./tools/learn.js";
import { mermaidPack } from "./tools/mermaid.js";
import { pagesPack } from "./tools/pages.js";
import { pdfPack } from "./tools/pdf.js";
import { previewPack } from "./tools/preview.js";
import { readerPack } from "./tools/reader.js";
import { statePack } from "./tools/state.js";
import { structuredWorkspacesPack } from "./tools/structured-workspaces.js";
import { workspacePack } from "./tools/workspace.js";

export { isAllowedRenderRequest } from "./lib/page-network-guard.js";
export { RenderTimeoutError, withDeadline } from "./lib/render-deadline.js";
export type {
	BrowserPool,
	NetworkGuardMode,
	RenderBrowser,
	RenderPage,
} from "./services/browser-pool.js";
export { createConfig } from "./services/config.js";
export {
	readSettingsFile,
	writeSettingsFile,
} from "./services/settings.js";

export interface MaketServer {
	readonly config: Config;
	readonly url: string;
	readonly closed: boolean;
	/** Current user settings. The embedded host reads these to follow the
	 *  language without watching the file. */
	settings(): Settings;
	/** The named libraries in memory, least recently used first. */
	tenants(): string[];
	close(): Promise<void>;
}

export interface StartMaketServerOptions {
	config?: Config;
	bootstrap?: Omit<BootstrapInputs, "config">;
	loadEnvironment?: boolean;
	log?: (...values: unknown[]) => void;
	/** Called after every settings change, so an embedding host reacts to the
	 *  bus event instead of polling the settings file. */
	onSettingsChanged?: (settings: Settings) => void;
}

type ServerLog = (...values: unknown[]) => void;

interface RuntimeServices {
	assets: AssetsService;
	bus: Bus;
	collections: Collections;
	collectionCursors: CollectionCursors;
	documents: Documents;
	documentRenderer: DocumentRenderer;
	itemWindows: ItemWindows;
	mermaidDiagrams: MermaidDiagrams;
	pending: Annotations;
	settings: SettingsService;
	store: Store;
	structuredWorkspaces: StructuredWorkspaces;
	wsHandler: WorkspaceCommandHandler;
	wsRegistry: WsRegistry;
}

/** One library in memory: its scope, services and HTTP application. */
interface Library extends LibraryRuntime {
	readonly scope: AwilixContainer;
	readonly services: RuntimeServices;
	readonly app: Express;
}

interface RunningTransports {
	http: HttpServer;
	wss: WebSocketServer;
	url: string;
	publicWatcher: ReturnType<typeof watch> | null;
}

const toolPacks = [
	mermaidPack,
	assetsPack,
	chartesPack,
	collectionsPack,
	statePack,
	structuredWorkspacesPack,
	learnPack,
	pagesPack,
	documentsPack,
	canvasPack,
	htmlPack,
	workspacePack,
	previewPack,
	readerPack,
	pdfPack,
	gmailPack,
];

const toolPackManifest = {
	packs: {
		mermaid: {},
		assets: {},
		chartes: {},
		collections: {},
		state: {},
		"structured-workspaces": {},
		learn: {},
		pages: {},
		documents: {},
		canvas: {},
		html: {},
		workspace: {},
		preview: {},
		reader: {},
		pdf: {},
		gmail: {},
	},
};

function closeHttpServer(server: HttpServer): Promise<void> {
	return new Promise((resolve, reject) => {
		server.close((error) => (error ? reject(error) : resolve()));
		server.closeAllConnections();
	});
}

function createServerLog(config: Config, override?: ServerLog): ServerLog {
	if (override) return override;
	const logFile = join(
		config.DATA_DIR || join(homedir(), ".maket"),
		"server.log",
	);
	return (...values: unknown[]) => {
		const line = `${new Date().toISOString()} ${values.join(" ")}\n`;
		process.stderr.write(line);
		try {
			writeFileSync(logFile, line, { flag: "a" });
		} catch {}
	};
}

// The composition root resolves one typed view of the Awilix service graph.
// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
function resolveRuntimeServices(container: AwilixContainer): RuntimeServices {
	return {
		assets: container.resolve<AssetsService>("assets"),
		bus: container.resolve<Bus>("bus"),
		collections: container.resolve<Collections>("collections"),
		collectionCursors:
			container.resolve<CollectionCursors>("collectionCursors"),
		documents: container.resolve<Documents>("documents"),
		documentRenderer: container.resolve<DocumentRenderer>("documentRenderer"),
		itemWindows: container.resolve<ItemWindows>("itemWindows"),
		mermaidDiagrams: container.resolve<MermaidDiagrams>("mermaidDiagrams"),
		pending: container.resolve<Annotations>("pending"),
		settings: container.resolve<SettingsService>("settings"),
		store: container.resolve<Store>("store"),
		structuredWorkspaces: container.resolve<StructuredWorkspaces>(
			"structuredWorkspaces",
		),
		wsHandler: container.resolve<WorkspaceCommandHandler>("wsHandler"),
		wsRegistry: container.resolve<WsRegistry>("wsRegistry"),
	};
}

/** Library start: thumbnails of an older layout are renamed once. */
function prepareLibrary(services: RuntimeServices, log: ServerLog): void {
	const migration = services.assets.migrateLegacyThumbs();
	if (migration.migrated || migration.orphansDeleted || migration.ambiguous) {
		log(
			`[boot] Thumb migration: migrated=${migration.migrated} orphans=${migration.orphansDeleted} ambiguous=${migration.ambiguous}`,
		);
	}
}

function registerExecutableTools(
	container: AwilixContainer,
	log: ServerLog,
	announce: boolean,
): Map<string, ToolHandler> {
	const { loadedPacks, toolRegistry } = registerToolPacks(
		container,
		toolPackManifest,
		toolPacks,
	);
	assertActivityContract(toolRegistry);
	if (announce) log(`[boot] Plugins loaded: ${loadedPacks.join(", ")}`);
	return toolRegistry;
}

function assertManifestMatchesRegistry(
	config: Config,
	toolRegistry: ReadonlyMap<string, ToolHandler>,
): void {
	const manifestPath = join(config.PACKAGE_DIR, "manifest.json");
	if (!existsSync(manifestPath)) return;
	const manifest = JSON.parse(readFileSync(manifestPath, "utf-8")) as {
		tools?: { name: string }[];
	};
	const manifestNames = new Set(
		(manifest.tools || []).map((tool) => tool.name),
	);
	const registryNames = new Set(toolRegistry.keys());
	const onlyInManifest = [...manifestNames].filter(
		(name) => !registryNames.has(name),
	);
	const onlyInRegistry = [...registryNames].filter(
		(name) => !manifestNames.has(name),
	);
	if (onlyInManifest.length || onlyInRegistry.length) {
		throw new Error(
			`manifest.json ↔ toolRegistry drift — in manifest only: [${onlyInManifest.join(", ")}]; in registry only: [${onlyInRegistry.join(", ")}]`,
		);
	}
}

function contentSecurityPolicy(
	_req: Request,
	res: Response,
	next: NextFunction,
) {
	res.setHeader("X-Content-Type-Options", "nosniff");
	res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
	res.setHeader(
		"Permissions-Policy",
		"camera=(), microphone=(), geolocation=()",
	);
	res.setHeader("X-Frame-Options", "SAMEORIGIN");
	res.setHeader(
		"Content-Security-Policy",
		"default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src * data: blob:; connect-src 'self' ws: wss: http: https:; script-src 'self' 'unsafe-eval'; object-src 'none'; base-uri 'self'; form-action 'self'",
	);
	next();
}

/** Serves every route also under BASE_PATH, so prefixed browser URLs resolve
 *  when Maket is reached directly instead of through a stripping gateway. */
function basePathAlias(basePath: string) {
	return (req: Request, _res: Response, next: NextFunction) => {
		const rest = req.url.slice(basePath.length);
		if (req.url.startsWith(basePath) && (rest === "" || /^[/?]/.test(rest))) {
			req.url = rest.startsWith("/") ? rest : `/${rest}`;
		}
		next();
	};
}

/** The HTTP application of one library: its routes, then the client. */
function createLibraryApp(config: Config, scope: AwilixContainer): Express {
	const app = express();
	app.disable("x-powered-by");
	mountRoutes(app, scope);
	app.use(express.static(config.PUBLIC_DIR, { maxAge: "1d" }));
	return app;
}

/** The HTTP application of the server: guards, then the library of the
 * request, held until its response ends. */
function createHttpApp(
	config: Config,
	origin: ServerOrigin,
	tenants: Tenants<Library>,
): Express {
	const app = express();
	app.disable("x-powered-by");
	if (config.BASE_PATH) app.use(basePathAlias(config.BASE_PATH));
	const parseJson = express.json({ limit: "5mb" });
	app.use((req, res, next) => {
		if (req.path === "/api/upload") {
			next();
			return;
		}
		parseJson(req, res, next);
	});
	app.use(contentSecurityPolicy);
	app.use(dispatchToLibrary(config, origin, tenants));
	return app;
}

/** Hand a request to the library it names, held until its response ends;
 * refuse an address of no library or a request from another library. */
// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
// The dispatch adapter couples designation, origin check and library lease.
function dispatchToLibrary(
	config: Config,
	origin: ServerOrigin,
	tenants: Tenants<Library>,
) {
	return (req: Request, res: Response, next: NextFunction) => {
		const designation = designate(config, origin, req.headers.host);
		if ("refusal" in designation) {
			res.status(404).type("text/plain").send(designation.refusal);
			return;
		}
		if (
			!isAllowedRequestOrigin(
				req.headers.host,
				req.headers.origin,
				config.TRUSTED_ORIGINS,
				designation.tenant,
			)
		) {
			res.status(403).end();
			return;
		}
		tenants.acquire(designation.tenant).then(({ runtime, release }) => {
			holdUntilAnswered(req, res, release);
			runtime.app(req, res, next);
		}, next);
	};
}

/** End the hold of a request when its response closes. A request that may
 * write and whose client left before the answer keeps the library until its
 * handler answers, so that its writes end before any release. */
function holdUntilAnswered(
	req: Request,
	res: Response,
	release: () => void,
): void {
	const reads = req.method === "GET" || req.method === "HEAD";
	let answered = false;
	let closed = false;
	const end = res.end.bind(res) as (...args: unknown[]) => Response;
	res.end = ((...args: unknown[]) => {
		const result = end(...args);
		answered = true;
		if (closed) release();
		return result;
	}) as Response["end"];
	res.once("close", () => {
		closed = true;
		if (answered || reads || res.writableEnded) release();
	});
}

/** The library a request names: the implicit one on a single-library
 * server, the tenant of its host on PostgreSQL. */
type Designation = { tenant: string | null } | { refusal: string };

function designate(
	config: Config,
	origin: ServerOrigin,
	host: string | undefined,
): Designation {
	if (config.STORE.kind !== "postgres") return { tenant: null };
	const tenant = hostTenant(host);
	if (tenant === null)
		return {
			refusal: `This Maket server serves each library at http://<tenant>.localhost:${origin.port}/; this address names none.`,
		};
	if (!config.STORE.tenants.includes(tenant))
		return { refusal: `No library named "${tenant}" on this Maket server.` };
	return { tenant };
}

function createWebSocketServer(
	http: HttpServer,
	config: Config,
	origin: ServerOrigin,
): WebSocketServer {
	return new WebSocketServer({
		server: http,
		verifyClient: ({ req }, callback) => {
			const designation = designate(config, origin, req.headers.host);
			if ("refusal" in designation) {
				callback(false, 404, designation.refusal);
				return;
			}
			if (acceptsWebSocketRequest(req, config, designation.tenant)) {
				callback(true);
				return;
			}
			callback(false, 403, "Forbidden");
		},
	});
}

function acceptsWebSocketRequest(
	req: IncomingMessage,
	config: Config,
	tenant: string | null,
): boolean {
	if (!req.headers.origin) return false;
	if (req.headers["sec-fetch-site"] === "cross-site") return false;
	return isAllowedRequestOrigin(
		req.headers.host,
		req.headers.origin,
		config.TRUSTED_ORIGINS,
		tenant,
	);
}

// WebSocket connection setup is the intentional adapter between wire state and domain services.
// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
/** Open a window on a library: send its initial state to the window while
 * it is open, and return the handler of its messages. Each message holds the
 * library until its command ends. */
async function openWindow(
	ws: WebSocket,
	services: RuntimeServices,
	activity: Activity,
	log: ServerLog,
	viewer = false,
): Promise<(raw: RawData) => void> {
	const {
		collections,
		collectionCursors,
		documents,
		itemWindows,
		pending,
		settings,
		structuredWorkspaces,
		wsHandler,
		wsRegistry,
	} = services;
	const initialState: WorkspaceStateSignal = {
		type: "state",
		doc: null,
		documentState: null,
		docList: await documents.list({ includeWorkspaceDocuments: viewer }),
		collections: viewer ? undefined : await collections.loadAll(),
		structuredWorkspaces: viewer
			? undefined
			: await structuredWorkspaces.listViews(),
		structuredWindows: viewer ? undefined : itemWindows.all(),
		collectionCursors: viewer ? undefined : await collectionCursors.snapshot(),
		annotations: viewer ? undefined : await pending.all(),
		charteCss: "",
		addToWorkspace: !viewer,
	};
	if (ws.readyState === ws.OPEN) {
		wsRegistry.add(ws as unknown as WsLike, { viewer });
		ws.on("close", () => wsRegistry.remove(ws as unknown as WsLike));
		ws.send(JSON.stringify(initialState));
		const initialSettings: SettingsSignal = {
			type: "settings",
			settings: settings.get(),
		};
		ws.send(JSON.stringify(initialSettings));
	}
	return (raw) => {
		const release = activity.hold();
		(async () => await wsHandler(JSON.parse(String(raw)), ws))()
			.catch((error) =>
				log(
					`WS message error: ${error instanceof Error ? error.message : String(error)}`,
				),
			)
			.finally(release);
	};
}

function listen(http: HttpServer, config: Config): Promise<string> {
	return new Promise((resolve, reject) => {
		const onError = (error: Error) => reject(error);
		http.once("error", onError);
		http.listen(config.PORT, config.HOST, () => {
			http.off("error", onError);
			const address = http.address();
			const port =
				typeof address === "object" && address ? address.port : config.PORT;
			resolve(`http://${config.HOST}:${port}`);
		});
	});
}

function watchPublicFiles(
	config: Config,
	tenants: Tenants<Library>,
	log: ServerLog,
): ReturnType<typeof watch> | null {
	if (config.COMPILED || config.PACKAGED || !existsSync(config.PUBLIC_DIR)) {
		return null;
	}
	let reloadTimer: ReturnType<typeof setTimeout> | null = null;
	return watch(config.PUBLIC_DIR, { recursive: true }, () => {
		if (reloadTimer) clearTimeout(reloadTimer);
		reloadTimer = setTimeout(() => {
			for (const library of tenants.loaded())
				library.services.wsRegistry.broadcast({ type: "reload" });
			log("Live reload triggered");
		}, 200);
	});
}

async function startTransports(
	config: Config,
	origin: ServerOrigin,
	tenants: Tenants<Library>,
	log: ServerLog,
): Promise<RunningTransports> {
	const app = createHttpApp(config, origin, tenants);
	const http = createServer(app);
	const wss = configureWebSocketServer(http, config, origin, tenants, log);
	try {
		const url = await listen(http, config);
		const parsedUrl = URL.parse(url);
		origin.port = Number(parsedUrl?.port) || config.PORT;
		log(`[boot] HTTP listening on ${parsedUrl?.host ?? url}`);
		log(`Maket: ${url}`);
		installHttpErrorLogging(http, log);
		const publicWatcher = watchPublicFiles(config, tenants, log);
		return { http, wss, url, publicWatcher };
	} catch (error) {
		await closeFailedTransports(http, wss);
		throw error;
	}
}

async function closeFailedTransports(
	http: HttpServer,
	wss: WebSocketServer,
): Promise<void> {
	for (const client of wss.clients) client.terminate();
	try {
		wss.close();
	} catch {}
	http.closeAllConnections();
	if (http.listening) await closeHttpServer(http).catch(() => {});
}

/** The WebSocket server. A window's messages and its close are seen from
 * its first moment: a message sent before its library is ready is handled
 * once it is, and the hold of the window ends whenever the window closes. */
function configureWebSocketServer(
	http: HttpServer,
	config: Config,
	origin: ServerOrigin,
	tenants: Tenants<Library>,
	log: ServerLog,
): WebSocketServer {
	const wss = createWebSocketServer(http, config, origin);
	wss.on("error", (error) =>
		log(
			`WebSocket server error: ${error instanceof Error ? error.message : String(error)}`,
		),
	);
	wss.on("connection", (ws, request) => {
		const viewer =
			new URL(request.url ?? "/", "http://localhost").searchParams.get(
				"viewer",
			) === "1";
		const designation = designate(config, origin, request.headers.host);
		if ("refusal" in designation) {
			ws.close();
			return;
		}
		const early: RawData[] = [];
		let deliver: ((raw: RawData) => void) | null = null;
		let closed = false;
		ws.on("message", (raw) => {
			if (deliver) deliver(raw);
			else early.push(raw);
		});
		ws.once("close", () => {
			closed = true;
		});
		tenants.acquire(designation.tenant).then(
			async ({ runtime, release }) => {
				try {
					deliver = await openWindow(
						ws,
						runtime.services,
						runtime.activity,
						log,
						viewer,
					);
					for (const raw of early.splice(0)) deliver(raw);
				} catch (error) {
					log(
						`WebSocket library error: ${error instanceof Error ? error.message : String(error)}`,
					);
					ws.close();
				} finally {
					if (closed) release();
					else ws.once("close", release);
				}
			},
			(error) => {
				log(
					`WebSocket library error: ${error instanceof Error ? error.message : String(error)}`,
				);
				ws.close();
			},
		);
	});
	return wss;
}

function installHttpErrorLogging(http: HttpServer, log: ServerLog): void {
	http.on("error", (error) =>
		log(
			`[boot] HTTP error: ${(error as NodeJS.ErrnoException).code || error.message}`,
		),
	);
}

/** The data directories, then the container on the Store the configuration
 * asks for, unless a test injects its own; the container closes the
 * composed Store. */
/** What every library of the server is built with. */
interface LibraryContext {
	root: AwilixContainer;
	config: Config;
	storage: LibraryStorage;
	origin: ServerOrigin;
	bootstrap: StartMaketServerOptions["bootstrap"];
	log: ServerLog;
	onSettingsChanged?: (settings: Settings) => void;
}

/** Build the library `tenant` (null: the implicit library of a
 * single-library server) on its Store and in its own scope. */
// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
// Building a library is the composition root of one library.
async function buildLibrary(
	ctx: LibraryContext,
	tenant: string | null,
): Promise<Library> {
	const { root, bootstrap, log } = ctx;
	const config =
		tenant === null
			? ctx.config
			: { ...libraryConfig(ctx.config, tenant), PORT: ctx.origin.port };
	if (tenant !== null) ensureDirs(config);
	const collectionValidator = createCollectionValidator();
	const injected = tenant === null ? bootstrap?.store : undefined;
	const composedStore = injected
		? undefined
		: await ctx.storage.open(tenant, collectionValidator);
	const scope = root.createScope();
	try {
		registerLibraryServices(scope, {
			config,
			inputs: { ...bootstrap, store: injected, config, composedStore },
			collectionValidator,
			assetBaseUrl:
				tenant === null
					? undefined
					: () => `http://${tenantHostname(tenant)}:${ctx.origin.port}`,
		});
		const services = resolveRuntimeServices(scope);
		prepareLibrary(services, log);
		const registry = registerExecutableTools(scope, log, tenant === null);
		if (tenant === null) assertManifestMatchesRegistry(config, registry);
		registerServerEvents({ ...services, config });
		if (ctx.onSettingsChanged)
			services.bus.on("settings:changed", ctx.onSettingsChanged);
		return {
			name: tenant,
			scope,
			services,
			app: createLibraryApp(config, scope),
			activity: scope.resolve<Activity>("activity"),
			close: () => scope.dispose(),
		};
	} catch (error) {
		await scope.dispose().catch(() => {});
		await composedStore?.close().catch(() => {});
		throw error;
	}
}

/** A Store that refuses every call: the scope that checks the tools of a
 * multi-library server at startup reads no library. */
function refusingStore(): Store {
	return new Proxy({} as Store, {
		get: (_target, name) => () => {
			throw new Error(`The startup check reads no library (${String(name)}).`);
		},
	});
}

/** Check, without any library, that the tools a library registers match the
 * manifest and the activity contract. */
async function checkLibraryTools(
	root: AwilixContainer,
	config: Config,
	log: ServerLog,
): Promise<void> {
	const scope = root.createScope();
	try {
		registerLibraryServices(scope, {
			config,
			inputs: { store: refusingStore(), config },
			collectionValidator: createCollectionValidator(),
		});
		const registry = registerExecutableTools(scope, log, true);
		assertManifestMatchesRegistry(config, registry);
	} finally {
		await scope.dispose();
	}
}

// Server startup is the composition root and therefore intentionally coordinates independent owners.
// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
export async function startMaketServer(
	options: StartMaketServerOptions = {},
): Promise<MaketServer> {
	if (options.loadEnvironment !== false) loadEnvFile();
	const config = options.config ?? createConfig();
	const log = createServerLog(config, options.log);
	log("[boot] Building Awilix container...");
	const multi = config.STORE.kind === "postgres";
	if (options.bootstrap?.ensure !== false) {
		if (multi) mkdirSync(config.DATA_DIR, { recursive: true });
		else ensureDirs(config);
	}
	const root = createProcessContainer(config, options.bootstrap);
	const origin = root.resolve<ServerOrigin>("serverOrigin");
	let storage: LibraryStorage | undefined;
	let tenants: Tenants<Library> | undefined;
	let transports: RunningTransports;
	let library: Library | undefined;
	try {
		const opened = await openLibraryStorage(
			config,
			log,
			options.bootstrap?.wrapLibraryStore,
		);
		storage = opened;
		const ctx: LibraryContext = {
			root,
			config,
			storage: opened,
			origin,
			bootstrap: options.bootstrap,
			log,
			onSettingsChanged: options.onSettingsChanged,
		};
		tenants = createTenants<Library>({
			bound: multi ? config.TENANT_CACHE_SIZE : Number.POSITIVE_INFINITY,
			log,
			build: (tenant) => buildLibrary(ctx, tenant),
		});
		if (multi) await checkLibraryTools(root, config, log);
		else {
			const lease = await tenants.acquire(null);
			lease.release();
			library = lease.runtime;
		}
		transports = await startTransports(config, origin, tenants, log);
	} catch (error) {
		log(`[boot] ${error instanceof Error ? error.message : String(error)}`);
		await tenants?.closeAll().catch(() => {});
		await storage?.close().catch(() => {});
		await root.dispose().catch((disposeError) => {
			log(
				`[boot] Cleanup failed: ${disposeError instanceof Error ? disposeError.message : String(disposeError)}`,
			);
		});
		throw error;
	}
	const libraries = tenants;
	const openedStorage = storage;
	log("[boot] MCP endpoint ready at /mcp");
	let watcherClosed = false;
	let websocketClosed = false;
	let httpClosed = !transports.http.listening;
	let disposeAttempted = false;
	let disposed = false;
	let disposeError: unknown;
	let closed = false;
	const runtimeSettings = library?.services.settings;
	return {
		config,
		url: transports.url,
		settings: () =>
			runtimeSettings
				? runtimeSettings.get()
				: readSettingsFile(config.SETTINGS_PATH),
		tenants: () =>
			libraries
				.loaded()
				.map((loaded) => loaded.name)
				.filter((name): name is string => name !== null),
		get closed() {
			return closed;
		},
		async close() {
			if (closed) return;
			const errors: unknown[] = [];
			if (!watcherClosed) {
				try {
					transports.publicWatcher?.close();
					watcherClosed = true;
				} catch (error) {
					errors.push(error);
				}
			}
			if (!websocketClosed) {
				try {
					for (const client of transports.wss.clients) client.terminate();
					transports.wss.close();
					websocketClosed = true;
				} catch (error) {
					errors.push(error);
				}
			}
			if (!httpClosed) {
				try {
					if (transports.http.listening) await closeHttpServer(transports.http);
					httpClosed = !transports.http.listening;
				} catch (error) {
					httpClosed = !transports.http.listening;
					errors.push(error);
				}
			}
			if (!disposeAttempted) {
				disposeAttempted = true;
				try {
					try {
						await libraries.closeAll();
					} finally {
						try {
							await openedStorage.close();
						} finally {
							await root.dispose();
						}
					}
					disposed = true;
				} catch (error) {
					disposeError = error;
				}
			}
			if (disposeError) errors.push(disposeError);
			closed = watcherClosed && websocketClosed && httpClosed && disposed;
			if (errors.length === 1) throw errors[0];
			if (errors.length > 1)
				throw new AggregateError(errors, "Failed to close Maket server");
		},
	};
}
