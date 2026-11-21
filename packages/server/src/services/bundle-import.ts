import crypto from "node:crypto";
import { rmSync } from "node:fs";
import type { BundleAnnotationSnapshot } from "@maket/shared";
import type { Document, Store } from "@maket/store";
import { createDocument } from "@maket/store";
import { writeBundleAssets } from "../lib/asset-writer.js";
import { type DecodedBundle, uniqueName } from "../lib/maket-format.js";
import { stripActiveHtml } from "../lib/strip-active-html.js";
import type { Bus } from "./bus.js";
import type { Config } from "./config.js";
import type { DocumentStates } from "./document-states.js";
import type { Documents } from "./documents.js";
import type { StructuredWorkspaces } from "./structured-workspaces.js";

export interface BundleImportResult {
	version: number;
	exportedAt: string;
	documents: string[];
	renamed: { from: string; to: string }[];
	chartesAdded: string[];
	chartesSkipped: string[];
	collectionsAdded: string[];
	collectionsSkipped: string[];
	assetsWritten: number;
	assetsSkipped: number;
	assetsRejected: string[];
	statesImported: number;
	annotationsImported: number;
	structuredWorkspacesImported: string[];
}

export interface BundleImportService {
	restore(bundle: DecodedBundle): Promise<BundleImportResult>;
}

export interface BundleImportServiceDeps {
	documents: Documents;
	documentStates: Pick<DocumentStates, "initialize">;
	store: Store;
	bus: Bus;
	config: Config;
	structuredWorkspaces?: Pick<StructuredWorkspaces, "restorePortable">;
}

export function createBundleImportService(
	deps: BundleImportServiceDeps,
): BundleImportService {
	return {
		async restore(bundle) {
			const createdAssets: string[] = [];
			return await deps.bus.batch(async () => {
				try {
					return await deps.documents.exclusive(
						async () =>
							await deps.store.transaction(
								async () => await restoreBundle(deps, bundle, createdAssets),
							),
					);
				} catch (error) {
					for (const path of createdAssets) rmSync(path, { force: true });
					throw error;
				}
			});
		},
	};
}

// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
// Bundle restoration intentionally coordinates each persisted portable dependency behind one shared owner.
async function restoreBundle(
	deps: BundleImportServiceDeps,
	bundle: DecodedBundle,
	createdAssets: string[],
): Promise<BundleImportResult> {
	const imported = await importDocuments(deps, bundle);
	const structuredWorkspacesImported: string[] = [];
	for (const snapshot of bundle.structuredWorkspaces) {
		if (!deps.structuredWorkspaces)
			throw new Error("Structured Workspace import service is unavailable.");
		structuredWorkspacesImported.push(
			(
				await deps.structuredWorkspaces.restorePortable(
					snapshot,
					imported.documentsBySourceId,
				)
			).name,
		);
	}
	const annotationsImported = await importAnnotations(
		bundle.annotations,
		new Map(
			[...imported.documentsBySourceId].map(([id, document]) => [
				id,
				document.name,
			]),
		),
		deps.store,
	);
	if (annotationsImported > 0) await deps.bus.emit("annotations:changed", {});
	const chartes = await importChartes(bundle.chartes, deps.store, deps.bus);
	const collections = await importCollections(
		bundle.collections,
		deps.store,
		deps.bus,
	);
	const assets = writeBundleAssets(bundle.assets, deps.config.ASSETS_DIR, {
		onCreated: (path) => createdAssets.push(path),
	});
	if (assets.written > 0) await deps.bus.emit("assets:changed", {});
	await deps.bus.emit("toast", {
		key: "toast_bundle_imported",
		params: {
			documents: String(imported.documents.length),
			chartes: String(chartes.added.length),
			collections: String(collections.added.length),
			assets: String(assets.written),
		},
		level: "success",
	});
	return {
		version: bundle.version,
		exportedAt: bundle.exportedAt,
		documents: imported.documents.map((document) => document.name),
		renamed: imported.documents.flatMap((document, index) => {
			const from = bundle.documents[index]?.name;
			return from && from !== document.name
				? [{ from, to: document.name }]
				: [];
		}),
		chartesAdded: chartes.added,
		chartesSkipped: chartes.skipped,
		collectionsAdded: collections.added,
		collectionsSkipped: collections.skipped,
		assetsWritten: assets.written,
		assetsSkipped: assets.skipped,
		assetsRejected: assets.rejected,
		statesImported: imported.statesImported,
		annotationsImported,
		structuredWorkspacesImported,
	};
}

async function importDocuments(
	deps: Pick<
		BundleImportServiceDeps,
		"documents" | "documentStates" | "bus" | "store"
	>,
	bundle: DecodedBundle,
): Promise<{
	documents: Document[];
	statesImported: number;
	documentsBySourceId: Map<string, Document>;
}> {
	const imported: Document[] = [];
	let statesImported = 0;
	const documentsBySourceId = new Map<string, Document>();
	const stateByDocumentId = new Map(
		bundle.documentStates.map((state) => [state.documentId, state]),
	);
	for (const snapshot of bundle.documents) {
		const bundledState = snapshot.id
			? stateByDocumentId.get(snapshot.id)
			: undefined;
		const finalName = await uniqueName(
			snapshot.name,
			async (name) => await deps.documents.nameTaken(name),
		);
		const document = createDocument({
			name: finalName,
			category: snapshot.category || "general",
			dataModel: bundledState ? "static" : snapshot.dataModel,
			canvas: snapshot.canvas,
			meta: detachedBundleMeta(snapshot.meta),
			pages: sanitiseBundlePages(snapshot.pages),
			activePage: snapshot.activePage ?? 0,
			nextId: snapshot.nextId ?? 1,
			pinnedAt: normalizedPinnedAt(snapshot.pinnedAt),
		});
		await deps.documents.create(document, { validate: !bundledState });
		if (bundledState) {
			await deps.documentStates.initialize(
				finalName,
				bundledState.schema,
				bundledState.data,
			);
			if (bundledState.retention !== undefined) {
				await deps.store.setDocumentStateRetention(
					document.id,
					bundledState.retention,
				);
			}
			await deps.documents.change(finalName, () => undefined);
			statesImported++;
		}
		await deps.bus.emit("document:created", { docName: finalName });
		if (snapshot.id) {
			documentsBySourceId.set(snapshot.id, document);
		}
		imported.push(document);
	}
	return {
		documents: imported,
		statesImported,
		documentsBySourceId,
	};
}

async function importAnnotations(
	annotations: BundleAnnotationSnapshot[],
	documentNamesBySourceId: Map<string, string>,
	store: Store,
): Promise<number> {
	let imported = 0;
	for (const annotation of annotations) {
		const docName = documentNamesBySourceId.get(annotation.documentId);
		if (!docName) continue;
		await store.saveAnnotation({
			id: crypto.randomUUID(),
			docName,
			...(annotation.pageIndex !== undefined
				? { pageIndex: annotation.pageIndex }
				: {}),
			...(annotation.elementId !== undefined
				? { elementId: annotation.elementId }
				: {}),
			type: annotation.type,
			...(annotation.text !== undefined ? { text: annotation.text } : {}),
			...(annotation.file !== undefined ? { file: annotation.file } : {}),
			...(annotation.position !== undefined
				? { position: annotation.position }
				: {}),
			ts: annotation.ts,
		});
		imported++;
	}
	return imported;
}

function sanitiseBundlePages(
	pages: DecodedBundle["documents"][number]["pages"],
) {
	return pages?.length
		? pages.map((page) => {
				const detached = { ...page, provenance: undefined };
				return {
					...detached,
					html: page.html ? stripActiveHtml(page.html) : page.html,
				};
			})
		: undefined;
}

function detachedBundleMeta(meta: DecodedBundle["documents"][number]["meta"]) {
	const detached = { ...(meta ?? {}) };
	delete detached.structuredWorkspace;
	return detached;
}

async function importChartes(
	chartes: DecodedBundle["chartes"],
	store: Store,
	bus: Bus,
): Promise<{ added: string[]; skipped: string[] }> {
	const added: string[] = [];
	const skipped: string[] = [];
	for (const charte of chartes) {
		try {
			if (await store.loadCharte(charte.name)) {
				skipped.push(charte.name);
				continue;
			}
			await store.saveCharte(charte);
			await bus.emit("charte:updated", {
				name: charte.name,
				css: charte.css || "",
			});
			added.push(charte.name);
		} catch (error) {
			throw new Error(
				`Could not import charte "${charte.name}": ${errorMessage(error)}`,
				{ cause: error },
			);
		}
	}
	return { added, skipped };
}

/** Add the collections of a bundle whose name the library lacks; those added
 * together may cite one another, in any order. */
async function importCollections(
	collections: DecodedBundle["collections"],
	store: Store,
	bus: Bus,
): Promise<{ added: string[]; skipped: string[] }> {
	const { adding, skipped } = await partitionCollections(collections, store);
	const citedSchemas = new Map(
		adding.flatMap((collection) =>
			typeof collection.schema.$id === "string"
				? [[collection.schema.$id, collection.schema] as const]
				: [],
		),
	);
	const added: string[] = [];
	for (const collection of adding) {
		await importStep(collection.name, async () => {
			await store.saveCollection(collection, { citedSchemas });
			await bus.emit("collection:saved", { name: collection.name });
		});
		added.push(collection.name);
	}
	return { added, skipped };
}

/** The collections of a bundle to add, and the names it skips: those the
 * library holds, and the repeated ones. */
async function partitionCollections(
	collections: DecodedBundle["collections"],
	store: Store,
): Promise<{ adding: DecodedBundle["collections"]; skipped: string[] }> {
	const adding: DecodedBundle["collections"] = [];
	const skipped: string[] = [];
	const names = new Set<string>();
	for (const collection of collections) {
		const held = await importStep(
			collection.name,
			async () =>
				names.has(collection.name) ||
				(await store.loadCollection(collection.name)) !== null,
		);
		if (held) skipped.push(collection.name);
		else adding.push(collection);
		names.add(collection.name);
	}
	return { adding, skipped };
}

/** `step` of the import of collection `name`, its failure named after it. */
async function importStep<T>(name: string, step: () => Promise<T>): Promise<T> {
	try {
		return await step();
	} catch (error) {
		throw new Error(
			`Could not import collection "${name}": ${errorMessage(error)}`,
			{ cause: error },
		);
	}
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** A bundled pin timestamp in ISO 8601 UTC, so pinned documents sort by
 * string comparison whatever format the bundle used. */
export function normalizedPinnedAt(
	pinnedAt: string | null | undefined,
): string | null {
	if (!pinnedAt) return null;
	const time = Date.parse(pinnedAt);
	return Number.isNaN(time) ? null : new Date(time).toISOString();
}
