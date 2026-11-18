import type { Store } from "@maket/store";
import { refreshMermaidHtml } from "../lib/mermaid-document.js";
import { type Documents, refuse } from "./documents.js";

export interface MermaidDiagramRefresh {
	docNames: string[];
	errors: Array<{ docName: string; page: number; message: string }>;
}

export interface MermaidDiagrams {
	refreshCharte(name: string): Promise<MermaidDiagramRefresh>;
	refreshDocument(docName: string): Promise<MermaidDiagramRefresh>;
}

export interface MermaidDiagramsDeps {
	documents: Documents;
	store: Pick<Store, "listDocumentsByCharte">;
}

const UNCHANGED = "unchanged";

/** Rerender the Mermaid diagrams of a document with its charte; `load`
 * reads a document the registry does not hold. */
async function refreshDocument(
	documents: Documents,
	docName: string,
	load: boolean,
): Promise<MermaidDiagramRefresh> {
	const current = load
		? await documents.resolveOrLoad(docName)
		: documents.resolve(docName);
	if (!current) return { docNames: [], errors: [] };
	const charteName = current.meta.charte;
	const resolvedCharte = await documents.charte(current);
	const errors: MermaidDiagramRefresh["errors"] = [];
	try {
		const outcome = await documents.change(docName, (doc) => {
			errors.length = 0;
			if (doc.meta.charte !== charteName) return refuse(UNCHANGED);
			let changed = false;
			for (const [pageIndex, page] of doc.pages.entries()) {
				const result = refreshMermaidHtml(page.html ?? "", resolvedCharte);
				if (result.refreshed > 0) {
					page.html = result.html;
					changed = true;
				}
				for (const message of result.errors) {
					errors.push({ docName: doc.name, page: pageIndex + 1, message });
				}
			}
			return changed ? doc.name : refuse(UNCHANGED);
		});
		return { docNames: outcome.ok ? [outcome.value] : [], errors };
	} catch (error) {
		errors.push({
			docName,
			page: 0,
			message: error instanceof Error ? error.message : String(error),
		});
		return { docNames: [], errors };
	}
}

// Charte-driven rerendering intentionally coordinates document lookup, HTML rendering, and atomic persistence.
// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
async function refreshCharteDocuments(
	deps: MermaidDiagramsDeps,
	name: string,
): Promise<MermaidDiagramRefresh> {
	const docNames: string[] = [];
	const errors: MermaidDiagramRefresh["errors"] = [];
	for (const reference of await deps.store.listDocumentsByCharte(name)) {
		const result = await refreshDocument(deps.documents, reference.name, true);
		docNames.push(...result.docNames);
		errors.push(...result.errors);
	}
	return { docNames, errors };
}

export function createMermaidDiagrams(
	deps: MermaidDiagramsDeps,
): MermaidDiagrams {
	return {
		refreshCharte: async (name) => await refreshCharteDocuments(deps, name),
		refreshDocument: async (docName) =>
			await refreshDocument(deps.documents, docName, false),
	};
}
