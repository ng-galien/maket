/**
 * Text edit, onboarding, layout and workspace display handlers.
 */

import type { WorkspaceCommand, WorkspaceStateSignal } from "@maket/shared";
import type { Document } from "@maket/store";
import type WebSocket from "ws";
import {
	createOnboardingDocument,
	localizeOnboardingDocument,
	onboardingDocumentName,
	onboardingLocale,
} from "../../lib/onboarding-document.js";
import type { WsHandlerContext } from "./context.js";
import { log } from "./context.js";

export async function handleOpenOnboarding(
	ctx: WsHandlerContext,
	msg: Extract<WorkspaceCommand, { type: "open_onboarding" }>,
	ws: WebSocket,
): Promise<void> {
	const opened = await onboardingDocument(ctx, onboardingLocale(msg.lang));
	await ctx.documents.hold(opened.name, async (doc) => {
		if (doc) await sendOnboardingState(ctx, ws, doc);
	});
}

async function onboardingDocument(
	ctx: WsHandlerContext,
	locale: ReturnType<typeof onboardingLocale>,
): Promise<Document> {
	const name = onboardingDocumentName();
	const existing = await ctx.documents.change(name, (document) => {
		localizeOnboardingDocument(document, locale);
	});
	if (existing.ok) return existing.document;
	return await ctx.documents.create(createOnboardingDocument(locale));
}

export function handleWorkspaceUpdate(
	ctx: WsHandlerContext,
	msg: Extract<WorkspaceCommand, { type: "workspace_update" }>,
): void {
	ctx.displayedDocuments.replace(msg.displayed || []);
}

export async function handleTextEdit(
	ctx: WsHandlerContext,
	msg: Extract<WorkspaceCommand, { type: "text_edit" }>,
): Promise<void> {
	if (!msg.docName || !msg.elementId || msg.html == null) {
		log(
			`[text_edit] FAIL: missing fields — docName:${msg.docName} elementId:${msg.elementId} html:${msg.html != null}`,
		);
		return;
	}
	const doc = await ctx.documents.resolveOrLoad(msg.docName);
	const shownIndex =
		typeof msg.pageIndex === "number" ? msg.pageIndex : (doc?.activePage ?? 0);
	const result = await ctx.pageComposition.editElementHtml(
		msg.docName,
		shownIndex,
		msg.elementId,
		msg.html,
	);
	if (result.ok) {
		log(`[text_edit] OK: ${msg.docName} → ${msg.elementId}`);
		return;
	}
	log(`[text_edit] FAIL: ${result.refusal.message}`);
	if (
		doc &&
		result.refusal.code !== "not_found" &&
		result.refusal.code !== "element_not_found"
	)
		await ctx.broadcastState(doc);
}

// The onboarding state assembles one wire snapshot from domain-owned services.
// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
async function sendOnboardingState(
	ctx: WsHandlerContext,
	ws: WebSocket,
	doc: Document,
): Promise<void> {
	const state: WorkspaceStateSignal = {
		type: "state",
		doc: ctx.documents.lightView(await ctx.documentRenderer.render(doc)),
		documentState: await ctx.documentRenderer.stateView(doc),
		docList: await ctx.documents.list(),
		collections: await ctx.collections.loadAll(),
		collectionCursors: await ctx.collectionCursors.snapshot(),
		annotations: await ctx.pending.all(),
		charteCss: await ctx.documents.charteCss(doc),
		addToWorkspace: true,
		focus: true,
	};
	ws.send(JSON.stringify(state));
}
