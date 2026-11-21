import { existsSync, readFileSync, watch, writeFileSync } from "node:fs";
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
import { type WebSocket, WebSocketServer } from "ws";
import {
	type BootstrapInputs,
	type ComposedStore,
	composeStore,
	createProcessContainer,
	registerLibraryServices,
} from "./bootstrap.js";
import { assertActivityContract } from "./core/activity-contract.js";
import type { ToolHandler } from "./core/container.js";
import { registerToolPacks } from "./core/tool-pack-registry.js";
import { isAllowedRequestOrigin } from "./lib/local-origin.js";
import { mountRoutes } from "./routes/index.js";
import { registerServerEvents } from "./server-events.js";
import type { Activity } from "./services/activity.js";
import type { Annotations } from "./services/annotations.js";
import type { AssetsService } from "./services/assets.js";
import type { Bus } from "./services/bus.js";
import type { CollectionCursors } from "./services/collection-cursor.js";
import type { Collections } from "./services/collections.js";
import type { Config } from "./services/config.js";
import { createConfig, ensureDirs, loadEnvFile } from "./services/config.js";
import type { DocumentRenderer } from "./services/document-renderer.js";
import type { Documents } from "./services/documents.js";
import type { ItemWindows } from "./services/item-windows.js";
import type { MermaidDiagrams } from "./services/mermaid-diagrams.js";
import type { SettingsService } from "./services/settings.js";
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
): Map<string, ToolHandler> {
	const { loadedPacks, toolRegistry } = registerToolPacks(
		container,
		toolPackManifest,
		toolPacks,
	);
	assertActivityContract(toolRegistry);
	log(`[boot] Plugins loaded: ${loadedPacks.join(", ")}`);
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

function localRequestGuard(trustedOrigins: readonly string[]) {
	return (req: Request, res: Response, next: NextFunction) => {
		if (
			!isAllowedRequestOrigin(
				req.headers.host,
				req.headers.origin,
				trustedOrigins,
			)
		) {
			res.status(403).end();
			return;
		}
		next();
	};
}

function contentSecurityPolicy(
	_req: Request,
	res: Response,
	next: NextFunction,
) {
	res.setHeader(
		"Content-Security-Policy",
		"default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src * data: blob:; connect-src 'self' ws: wss: http: https:; script-src 'self' 'unsafe-eval'",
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
function createHttpApp(config: Config, tenants: Tenants<Library>): Express {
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
	app.use(localRequestGuard(config.TRUSTED_ORIGINS));
	app.use(contentSecurityPolicy);
	app.use((req, res, next) => {
		tenants.acquire(null).then(({ runtime, release }) => {
			res.once("close", release);
			runtime.app(req, res, next);
		}, next);
	});
	return app;
}

function createWebSocketServer(
	http: HttpServer,
	trustedOrigins: readonly string[],
): WebSocketServer {
	return new WebSocketServer({
		server: http,
		verifyClient: ({ req }, callback) => {
			if (acceptsWebSocketRequest(req, trustedOrigins)) {
				callback(true);
				return;
			}
			callback(false, 403, "Forbidden");
		},
	});
}

function acceptsWebSocketRequest(
	req: IncomingMessage,
	trustedOrigins: readonly string[],
): boolean {
	return isAllowedRequestOrigin(
		req.headers.host,
		req.headers.origin,
		trustedOrigins,
	);
}

// WebSocket connection setup is the intentional adapter between wire state and domain services.
// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
async function handleWebSocketConnection(
	ws: WebSocket,
	services: RuntimeServices,
	log: ServerLog,
	viewer = false,
): Promise<void> {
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
	wsRegistry.add(ws as unknown as WsLike, { viewer });
	ws.send(JSON.stringify(initialState));
	const initialSettings: SettingsSignal = {
		type: "settings",
		settings: settings.get(),
	};
	ws.send(JSON.stringify(initialSettings));
	ws.on("message", async (raw) => {
		try {
			await wsHandler(JSON.parse(String(raw)), ws);
		} catch (error) {
			log(
				`WS message error: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	});
	ws.on("close", () => wsRegistry.remove(ws as unknown as WsLike));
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
	tenants: Tenants<Library>,
	log: ServerLog,
): Promise<RunningTransports> {
	const app = createHttpApp(config, tenants);
	const http = createServer(app);
	const wss = configureWebSocketServer(
		http,
		tenants,
		log,
		config.TRUSTED_ORIGINS,
	);
	try {
		const url = await listen(http, config);
		log(`[boot] HTTP listening on ${new URL(url).host}`);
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

function configureWebSocketServer(
	http: HttpServer,
	tenants: Tenants<Library>,
	log: ServerLog,
	trustedOrigins: readonly string[],
): WebSocketServer {
	const wss = createWebSocketServer(http, trustedOrigins);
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
		tenants.acquire(null).then(
			async ({ runtime, release }) => {
				ws.once("close", release);
				await handleWebSocketConnection(ws, runtime.services, log, viewer);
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
	bootstrap: StartMaketServerOptions["bootstrap"];
	log: ServerLog;
	onSettingsChanged?: (settings: Settings) => void;
}

/** Build the single library of the server on the Store its configuration
 * names, unless a test injects its own Store. */
// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
// Building a library is the composition root of one library.
async function buildLibrary(ctx: LibraryContext): Promise<Library> {
	const { root, config, bootstrap, log } = ctx;
	const collectionValidator = createCollectionValidator();
	let composedStore: ComposedStore | undefined;
	const scope = root.createScope();
	try {
		if (!bootstrap?.store)
			composedStore = await composeStore(config, log, collectionValidator);
		registerLibraryServices(scope, {
			config,
			inputs: { ...bootstrap, config, composedStore },
			collectionValidator,
		});
		const services = resolveRuntimeServices(scope);
		prepareLibrary(services, log);
		const registry = registerExecutableTools(scope, log);
		assertManifestMatchesRegistry(config, registry);
		registerServerEvents({ ...services, config });
		if (ctx.onSettingsChanged)
			services.bus.on("settings:changed", ctx.onSettingsChanged);
		return {
			name: null,
			scope,
			services,
			app: createLibraryApp(config, scope),
			activity: scope.resolve<Activity>("activity"),
			close: () => scope.dispose(),
		};
	} catch (error) {
		await scope.dispose().catch(() => {});
		if (!scope.hasRegistration("store"))
			await composedStore?.close().catch(() => {});
		throw error;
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
	if (options.bootstrap?.ensure !== false) ensureDirs(config);
	const root = createProcessContainer(config, options.bootstrap);
	const tenants = createTenants<Library>({
		bound: Number.POSITIVE_INFINITY,
		log,
		build: () =>
			buildLibrary({
				root,
				config,
				bootstrap: options.bootstrap,
				log,
				onSettingsChanged: options.onSettingsChanged,
			}),
	});
	let transports: RunningTransports;
	let library: Library;
	try {
		const lease = await tenants.acquire(null);
		lease.release();
		library = lease.runtime;
		transports = await startTransports(config, tenants, log);
	} catch (error) {
		log(`[boot] ${error instanceof Error ? error.message : String(error)}`);
		await tenants.closeAll().catch(() => {});
		await root.dispose().catch((disposeError) => {
			log(
				`[boot] Cleanup failed: ${disposeError instanceof Error ? disposeError.message : String(disposeError)}`,
			);
		});
		throw error;
	}
	log("[boot] MCP endpoint ready at /mcp");
	let watcherClosed = false;
	let websocketClosed = false;
	let httpClosed = !transports.http.listening;
	let disposeAttempted = false;
	let disposed = false;
	let disposeError: unknown;
	let closed = false;
	const runtimeSettings = library.services.settings;
	return {
		config,
		url: transports.url,
		settings: () => runtimeSettings.get(),
		tenants: () =>
			tenants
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
						await tenants.closeAll();
					} finally {
						await root.dispose();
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
