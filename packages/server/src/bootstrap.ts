/**
 * bootstrap — build the Awilix containers: the process container, which
 * holds only what no library owns, and one scope per library, which holds
 * every service, tool and router of that library.
 *
 * Single place where concrete service implementations are wired to their
 * registration names. Handlers and tool packs resolve services from the
 * library scope by destructured parameter name.
 */

import {
	type CollectionValidator,
	createCollectionValidator,
} from "@maket/shared";
import type { Store } from "@maket/store";
import { createPostgresStore, openPostgresPool } from "@maket/store-postgres";
import { createSQLiteStore } from "@maket/store-sqlite";
import type { AwilixContainer } from "awilix";
import { asFunction, asValue, createContainer } from "awilix";
import { createAppRouter } from "./routes/app.routes.js";
import { createAssetsRouter } from "./routes/assets.routes.js";
import { createChartesRouter } from "./routes/chartes.routes.js";
import { createExportRouter } from "./routes/export.routes.js";
import { createGmailRouter } from "./routes/gmail.routes.js";
import { createMcpRouter } from "./routes/mcp.routes.js";
import { createMcpHttpHandler } from "./routes/mcp-handler.js";
import { createOAuthRouter } from "./routes/oauth.routes.js";
import { createThumbnailRouter } from "./routes/thumbnail.routes.js";
import { createActivity } from "./services/activity.js";
import { createAnnotations } from "./services/annotations.js";
import { createAssetsService } from "./services/assets.js";
import type { BrowserPool } from "./services/browser-pool.js";
import { createBundleExportService } from "./services/bundle-export.js";
import { createBundleImportService } from "./services/bundle-import.js";
import { createBus } from "./services/bus.js";
import { createCollectionCursors } from "./services/collection-cursor.js";
import { createCollectionRenderer } from "./services/collection-renderer.js";
import { createCollections } from "./services/collections.js";
import { type Config, createConfig, ensureDirs } from "./services/config.js";
import { createDisplayedDocuments } from "./services/displayed-documents.js";
import { createDocumentRenderer } from "./services/document-renderer.js";
import { createDocumentStateMutations } from "./services/document-state-mutations.js";
import { createDocumentStates } from "./services/document-states.js";
import { createDocuments, type Documents } from "./services/documents.js";
import {
	createAbsentGmailClient,
	createGmailClient,
	type GmailClient,
} from "./services/gmail-client.js";
import { createItemSources } from "./services/item-sources/item-sources.js";
import { createItemWindows } from "./services/item-windows.js";
import {
	createLayoutService,
	type LayoutServiceDeps,
} from "./services/layout.js";
import { createMcpAppViews } from "./services/mcp-app-views.js";
import { createMermaidDiagrams } from "./services/mermaid-diagrams.js";
import { createPageComposition } from "./services/page-composition.js";
import { createPageFlow, type PageFlowDeps } from "./services/page-flow.js";
import { createPdfService } from "./services/pdf.js";
import { createSettings } from "./services/settings.js";
import { createStateRenderSlots } from "./services/state-render-slots.js";
import { createStateRenderer } from "./services/state-renderer.js";
import { createStructuredWorkspaces } from "./services/structured-workspaces.js";
import { createThumbnailService } from "./services/thumbnail.js";
import { createWsHandler } from "./services/ws-handler/index.js";
import { createWsRegistry } from "./services/ws-registry.js";

/**
 * Test overrides for services whose concrete implementation is expensive or
 * side-effecting (SQLite file I/O, Gmail OAuth, document cache hydration).
 */
export interface BootstrapInputs {
	/** Optional pre-built config (tests). Defaults to `createConfig()`. */
	config?: Config;
	/** When true (default), ensures writable data dirs exist on disk. */
	ensure?: boolean;
	/** Optional Store override — tests pass an in-memory store and close it
	 * themselves. */
	store?: Store;
	/** The Store `composeStore` created; the library scope closes it, then
	 * its pool, when it is disposed. */
	composedStore?: ComposedStore;
	/** Optional Documents override — tests inject a stub. */
	documents?: Documents;
	/** Optional GmailClient override — tests inject a stub. */
	gmailClient?: GmailClient;
	/** Optional render-browser override — Electron supplies its embedded
	 * Chromium while the standalone server uses Puppeteer. */
	browserPool?: BrowserPool;
	/** Owned render-browser factory. The headless entry point supplies the
	 * Puppeteer implementation; Electron supplies `browserPool` instead. */
	browserPoolFactory?: () => BrowserPool;
	/** Tests: wrap the Store a library opens. */
	wrapLibraryStore?: (tenant: string | null, store: Store) => Store;
}

/** A Store and the way to release it with its connections. */
export interface ComposedStore {
	store: Store;
	close(): Promise<void>;
}

/** The registrations of the process container; nothing else may live there. */
export const PROCESS_REGISTRATIONS = [
	"config",
	"browserPool",
	"mcpAppViews",
	"serverOrigin",
] as const;

/** The port the server listens on, known once it listens. */
export interface ServerOrigin {
	port: number;
}

/** Where the libraries of a server keep their data. */
export interface LibraryStorage {
	/** The Store of the library `tenant` (null: the implicit library). */
	open(
		tenant: string | null,
		collectionValidator: CollectionValidator,
	): Promise<ComposedStore>;
	/** Release what the storage holds once every Store is closed. */
	close(): Promise<void>;
}

/**
 * Open the storage the configuration asks for: the SQLite file of the
 * implicit library, or the PostgreSQL pool of the application role shared
 * by the Stores of the tenants.
 */
export async function openLibraryStorage(
	config: Config,
	log: (...values: unknown[]) => void,
	wrap: (tenant: string | null, store: Store) => Store = (_tenant, store) =>
		store,
): Promise<LibraryStorage> {
	const wanted = config.STORE;
	if (wanted.kind === "sqlite") {
		return {
			async open(tenant, collectionValidator) {
				const store = createSQLiteStore(wanted.path, { collectionValidator });
				log(`[boot] Store: SQLite ${wanted.path}`);
				return {
					store: wrap(tenant, store),
					close: async () => await store.close(),
				};
			},
			close: async () => {},
		};
	}
	const opened = await openPostgresPool({
		url: wanted.url,
		size: config.POSTGRES_POOL_SIZE,
		onIdleError: (error) =>
			log(`[store] PostgreSQL idle connection error: ${error.message}`),
	});
	log(`[boot] Store: PostgreSQL, tenants ${wanted.tenants.join(",")}`);
	return {
		async open(tenant, collectionValidator) {
			if (tenant === null)
				throw new Error("A PostgreSQL library is opened by its tenant.");
			const store = await createPostgresStore({
				pool: opened.pool,
				tenantId: tenant,
				collectionValidator,
			});
			return {
				store: wrap(tenant, store),
				close: async () => await store.close(),
			};
		},
		close: () => opened.close(),
	};
}

function storeRegistration(config: Config, inputs: BootstrapInputs) {
	if (inputs.store) return asValue(inputs.store);
	const composed = inputs.composedStore;
	if (composed)
		return asFunction(() => composed.store)
			.scoped()
			.disposer(async () => await composed.close());
	if (config.STORE.kind !== "sqlite")
		throw new Error("A PostgreSQL Store is created by composeStore.");
	const path = config.STORE.path;
	return asFunction(({ collectionValidator }) =>
		createSQLiteStore(path, { collectionValidator }),
	)
		.scoped()
		.disposer(async (s) => await s.close());
}

function gmailRegistration(config: Config, inputs: BootstrapInputs) {
	if (inputs.gmailClient) return asValue(inputs.gmailClient);
	if (config.STORE.kind === "postgres")
		return asValue(createAbsentGmailClient());
	return asFunction(() =>
		createGmailClient({ dataDir: config.DATA_DIR }),
	).scoped();
}

/** The process container: configuration, render browser and MCP views. */
export function createProcessContainer(
	config: Config,
	inputs: Pick<BootstrapInputs, "browserPool" | "browserPoolFactory"> = {},
): AwilixContainer {
	if (!inputs.browserPool && !inputs.browserPoolFactory) {
		throw new Error("A browser pool or browser pool factory is required");
	}
	const root = createContainer({ strict: true });
	root.register({
		config: asValue(config),
		browserPool: inputs.browserPool
			? asValue(inputs.browserPool)
			: asFunction(inputs.browserPoolFactory as () => BrowserPool)
					.singleton()
					.disposer((p) => p.dispose()),
		mcpAppViews: asFunction(createMcpAppViews).singleton(),
		serverOrigin: asValue<ServerOrigin>({ port: config.PORT }),
	});
	return root;
}

/** What a library scope is built from. */
export interface LibrarySetup {
	/** The configuration of the library (its folders and settings file). */
	config: Config;
	inputs: BootstrapInputs;
	collectionValidator: CollectionValidator;
	/** Where renders of a tenant read its images; absent for the implicit
	 * library, which keeps the address of a single-library server. */
	assetBaseUrl?: () => string;
}

/**
 * Register every service, router and MCP handler of one library on its
 * scope. All are scoped: each library resolves and caches its own.
 */
// code-moniker: ignore[maket-hygiene-limits-callable-size]
// The registration list is the composition root of a library, one entry per service.
export function registerLibraryServices(
	scope: AwilixContainer,
	setup: LibrarySetup,
): void {
	const { config, inputs } = setup;
	scope.register({
		container: asValue(scope),
		config: asValue(config),
		collectionValidator: asValue(setup.collectionValidator),
		activity: asFunction(createActivity).scoped(),
		bus: asFunction(createBus).scoped(),
		settings: asFunction(createSettings).scoped(),
		store: storeRegistration(config, inputs),
		documents: inputs.documents
			? asValue(inputs.documents)
			: asFunction(createDocuments).scoped(),
		pending: asFunction(createAnnotations).scoped(),
		displayedDocuments: asFunction(createDisplayedDocuments).scoped(),
		collections: asFunction(createCollections).scoped(),
		collectionRenderer: asFunction(createCollectionRenderer).scoped(),
		documentStates: asFunction(createDocumentStates).scoped(),
		documentStateMutations: asFunction(createDocumentStateMutations).scoped(),
		structuredWorkspaces: asFunction(createStructuredWorkspaces).scoped(),
		itemSources: asFunction(createItemSources).scoped(),
		itemWindows: asFunction(createItemWindows).scoped(),
		pageFlow: asFunction((cradle: PageFlowDeps) =>
			createPageFlow(cradle, { getAssetBaseUrl: setup.assetBaseUrl }),
		).scoped(),
		stateRenderSlots: asFunction(createStateRenderSlots).scoped(),
		stateRenderer: asFunction(createStateRenderer).scoped(),
		documentRenderer: asFunction(createDocumentRenderer).scoped(),
		collectionCursors: asFunction(createCollectionCursors).scoped(),
		bundleExportService: asFunction(createBundleExportService).scoped(),
		bundleImportService: asFunction(createBundleImportService).scoped(),
		wsRegistry: asFunction(createWsRegistry).scoped(),
		pageComposition: asFunction(createPageComposition).scoped(),
		wsHandler: asFunction(createWsHandler).scoped(),
		assets: asFunction(() =>
			createAssetsService({ assetsDir: config.ASSETS_DIR }),
		).scoped(),
		gmailClient: gmailRegistration(config, inputs),
		layout: asFunction((cradle: LayoutServiceDeps) =>
			createLayoutService(cradle, { getAssetBaseUrl: setup.assetBaseUrl }),
		).scoped(),
		mermaidDiagrams: asFunction(createMermaidDiagrams).scoped(),
		pdfService: asFunction(createPdfService).scoped(),
		thumbnailService: asFunction(createThumbnailService).scoped(),
		mcpHttpHandler: asFunction(createMcpHttpHandler)
			.scoped()
			.disposer((handler) => handler.close()),
		appRouter: asFunction(createAppRouter).scoped(),
		assetsRouter: asFunction(createAssetsRouter).scoped(),
		chartesRouter: asFunction(createChartesRouter).scoped(),
		exportRouter: asFunction(createExportRouter).scoped(),
		thumbnailRouter: asFunction(createThumbnailRouter).scoped(),
		oauthRouter: asFunction(createOAuthRouter).scoped(),
		gmailRouter: asFunction(createGmailRouter).scoped(),
		mcpRouter: asFunction(createMcpRouter).scoped(),
	});
}

/**
 * The container of a single library on its own process container: the
 * library scope, whose disposal also disposes its process container. Used by
 * tests and by hosts that serve one library.
 */
export function createAppContainer(
	inputs: BootstrapInputs = {},
): AwilixContainer {
	const config = inputs.config ?? createConfig();
	if (inputs.ensure !== false) ensureDirs(config);
	const root = createProcessContainer(config, inputs);
	const scope = root.createScope();
	registerLibraryServices(scope, {
		config,
		inputs,
		collectionValidator: createCollectionValidator(),
	});
	const disposeScope = scope.dispose.bind(scope);
	scope.dispose = async () => {
		try {
			await disposeScope();
		} finally {
			await root.dispose();
		}
	};
	return scope;
}
