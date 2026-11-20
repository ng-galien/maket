/**
 * bootstrap — build the Awilix container with all services registered.
 *
 * Single place where concrete service implementations are wired to their
 * registration names. Handlers and tool packs resolve services from the
 * container by destructured parameter name.
 */

import type { Store } from "@maket/store";
import { openPostgresStore } from "@maket/store-postgres";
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
import { createLayoutService } from "./services/layout.js";
import { createMcpAppViews } from "./services/mcp-app-views.js";
import { createMermaidDiagrams } from "./services/mermaid-diagrams.js";
import { createPageComposition } from "./services/page-composition.js";
import { createPageFlow } from "./services/page-flow.js";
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
 * Other services (`bus`, `layout`, `pdf`, `assets`, `wsRegistry`, `wsHandler`)
 * have no override because their default factories are cheap and deterministic
 * enough for integration tests — add one here if that stops being true.
 */
export interface BootstrapInputs {
	/** Optional pre-built config (tests). Defaults to `createConfig()`. */
	config?: Config;
	/** When true (default), ensures writable data dirs exist on disk. */
	ensure?: boolean;
	/** Optional Store override — tests pass an in-memory store and close it
	 * themselves. */
	store?: Store;
	/** The Store `composeStore` created; the container closes it, then its
	 * pool, when it is disposed. */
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
}

/** A Store and the way to release it with its connections. */
export interface ComposedStore {
	store: Store;
	close(): Promise<void>;
}

/**
 * Create the Store the configuration asks for: SQLite on its file, or
 * PostgreSQL for one tenant on a pool of the application role.
 */
export async function composeStore(
	config: Config,
	log: (...values: unknown[]) => void,
): Promise<ComposedStore> {
	const wanted = config.STORE;
	if (wanted.kind === "sqlite") {
		const store = createSQLiteStore(wanted.path);
		log(`[boot] Store: SQLite ${wanted.path}`);
		return { store, close: async () => await store.close() };
	}
	const opened = await openPostgresStore({
		url: wanted.url,
		tenantId: wanted.tenant,
		onIdleError: (error) =>
			log(`[store] PostgreSQL idle connection error: ${error.message}`),
	});
	log(`[boot] Store: PostgreSQL, tenant ${wanted.tenant}`);
	return opened;
}

function storeRegistration(config: Config, inputs: BootstrapInputs) {
	if (inputs.store) return asValue(inputs.store);
	const composed = inputs.composedStore;
	if (composed)
		return asFunction(() => composed.store)
			.singleton()
			.disposer(async () => await composed.close());
	if (config.STORE.kind !== "sqlite")
		throw new Error("A PostgreSQL Store is created by composeStore.");
	const path = config.STORE.path;
	return asFunction(() => createSQLiteStore(path))
		.singleton()
		.disposer(async (s) => await s.close());
}

function gmailRegistration(config: Config, inputs: BootstrapInputs) {
	if (inputs.gmailClient) return asValue(inputs.gmailClient);
	if (config.STORE.kind === "postgres")
		return asValue(createAbsentGmailClient());
	return asFunction(() =>
		createGmailClient({ dataDir: config.DATA_DIR }),
	).singleton();
}

export function createAppContainer(
	inputs: BootstrapInputs = {},
): AwilixContainer {
	const config = inputs.config ?? createConfig();
	if (inputs.ensure !== false) ensureDirs(config);
	if (!inputs.browserPool && !inputs.browserPoolFactory) {
		throw new Error("A browser pool or browser pool factory is required");
	}

	const container = createContainer({ strict: true });

	container.register({
		config: asValue(config),

		bus: asFunction(createBus).singleton(),
		settings: asFunction(createSettings).singleton(),

		store: storeRegistration(config, inputs),

		documents: inputs.documents
			? asValue(inputs.documents)
			: asFunction(createDocuments).singleton(),

		pending: asFunction(createAnnotations).singleton(),

		displayedDocuments: asFunction(createDisplayedDocuments).singleton(),

		collections: asFunction(createCollections).singleton(),

		collectionRenderer: asFunction(createCollectionRenderer).singleton(),

		documentStates: asFunction(createDocumentStates).singleton(),

		documentStateMutations: asFunction(
			createDocumentStateMutations,
		).singleton(),

		structuredWorkspaces: asFunction(createStructuredWorkspaces).singleton(),

		itemSources: asFunction(createItemSources).singleton(),
		itemWindows: asFunction(createItemWindows).singleton(),

		pageFlow: asFunction(createPageFlow).singleton(),

		stateRenderSlots: asFunction(createStateRenderSlots).singleton(),

		stateRenderer: asFunction(createStateRenderer).singleton(),

		documentRenderer: asFunction(createDocumentRenderer).singleton(),

		collectionCursors: asFunction(createCollectionCursors).singleton(),

		bundleExportService: asFunction(createBundleExportService).singleton(),

		bundleImportService: asFunction(createBundleImportService).singleton(),

		wsRegistry: asFunction(createWsRegistry).singleton(),

		pageComposition: asFunction(createPageComposition).singleton(),
		wsHandler: asFunction(createWsHandler).singleton(),

		assets: asFunction(() =>
			createAssetsService({ assetsDir: config.ASSETS_DIR }),
		).singleton(),

		gmailClient: gmailRegistration(config, inputs),

		layout: asFunction(createLayoutService).singleton(),

		mermaidDiagrams: asFunction(createMermaidDiagrams).singleton(),

		mcpAppViews: asFunction(createMcpAppViews).singleton(),

		browserPool: inputs.browserPool
			? asValue(inputs.browserPool)
			: asFunction(inputs.browserPoolFactory as () => BrowserPool)
					.singleton()
					.disposer((p) => p.dispose()),

		pdfService: asFunction(createPdfService).singleton(),

		thumbnailService: asFunction(createThumbnailService).singleton(),
	});

	container.register({
		container: asValue(container),
		mcpHttpHandler: asFunction(createMcpHttpHandler)
			.singleton()
			.disposer((handler) => handler.close()),
		appRouter: asFunction(createAppRouter).singleton(),
		assetsRouter: asFunction(createAssetsRouter).singleton(),
		chartesRouter: asFunction(createChartesRouter).singleton(),
		exportRouter: asFunction(createExportRouter).singleton(),
		thumbnailRouter: asFunction(createThumbnailRouter).singleton(),
		oauthRouter: asFunction(createOAuthRouter).singleton(),
		gmailRouter: asFunction(createGmailRouter).singleton(),
		mcpRouter: asFunction(createMcpRouter).singleton(),
	});

	return container;
}
