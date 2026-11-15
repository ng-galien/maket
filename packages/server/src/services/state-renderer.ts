import {
	type DocumentStateClientView,
	jsonPointersIntersect,
	renderDocumentStatePage,
	type StatePageProjection,
} from "@maket/shared";
import type { Document, Page } from "@maket/store";
import type { DocumentStates, DocumentStateView } from "./document-states.js";
import {
	type FlowRanges,
	flowedPageIdentity,
	markFlowedPage,
	type PageFlow,
	remapPageLinkNumbers,
} from "./page-flow.js";
import type { StateRenderSlots } from "./state-render-slots.js";

export interface StatePagesRender {
	pages: StatePageProjection[];
	/** True when a list flows onto continuation pages: `pages` then holds every
	 * rendered page with its identity. */
	flowed: boolean;
}

export interface StateRenderer {
	render(doc: Document): Promise<Document>;
	renderPages(doc: Document, paths: string[]): Promise<StatePagesRender>;
	clientView(doc: Document): Promise<DocumentStateClientView>;
}

export interface StateRendererDeps {
	documentStates: Pick<DocumentStates, "get">;
	pageFlow?: Pick<PageFlow, "pages">;
	stateRenderSlots?: Pick<StateRenderSlots, "forDocument">;
}

interface RenderedSourcePage {
	pages: Page[];
	dependencies: string[];
}

const FLOW_MARKER = /<!--\/?maket-flow(?::\d+:\d+)?-->/g;

export function stripFlowMarkers(html: string): string {
	return html.replace(FLOW_MARKER, "");
}

export function createStateRenderer(deps: StateRendererDeps): StateRenderer {
	async function stateView(doc: Document): Promise<DocumentStateView> {
		if (doc.dataModel !== "state") {
			throw new Error(`Document "${doc.name}" is not state-backed.`);
		}
		const state = await deps.documentStates.get(doc.name);
		if (!state) throw new Error(`Document "${doc.name}" has no state.`);
		return state;
	}

	async function renderSourcePage(
		doc: Document,
		page: Page,
		state: DocumentStateView,
	): Promise<RenderedSourcePage> {
		if (!page.html && !page.jsonForms)
			return { pages: [{ ...page, html: undefined }], dependencies: [] };
		const { data, schema } = state.current;
		const renderSlot = await deps.stateRenderSlots?.forDocument(doc);
		if (!page.html || !deps.pageFlow || doc.canvas.format === "AUTO") {
			const rendered = renderDocumentStatePage(page, data, {
				schema,
				renderSlot,
			});
			return {
				pages: [{ ...page, html: rendered.html }],
				dependencies: rendered.dependencies,
			};
		}
		const renderMarked = (ranges?: FlowRanges) => {
			const rendered = renderDocumentStatePage(page, data, {
				schema,
				renderSlot,
				flow: { mark: true, ranges },
			});
			return {
				html: rendered.html,
				lists: rendered.flowLists ?? [],
				dependencies: rendered.dependencies,
			};
		};
		const full = renderMarked();
		const plan = await deps.pageFlow.pages({
			doc,
			pageKey: page.id,
			full,
			render: renderMarked,
		});
		if (!plan) {
			return {
				pages: [{ ...page, html: stripFlowMarkers(full.html) }],
				dependencies: full.dependencies,
			};
		}
		return {
			pages: plan.map((ranges, index) => ({
				...page,
				...flowedPageIdentity(page, index, plan.length),
				html: markFlowedPage(
					stripFlowMarkers(renderMarked(ranges).html),
					index,
					plan.length,
				),
			})),
			dependencies: full.dependencies,
		};
	}

	async function renderAll(doc: Document): Promise<RenderedSourcePage[]> {
		const state = await stateView(doc);
		const rendered: RenderedSourcePage[] = [];
		for (const page of doc.pages)
			rendered.push(await renderSourcePage(doc, page, state));
		if (rendered.every((source) => source.pages.length === 1)) return rendered;
		const sourceStarts: number[] = [];
		let next = 0;
		for (const source of rendered) {
			sourceStarts.push(next);
			next += source.pages.length;
		}
		return rendered.map((source) => ({
			...source,
			pages: source.pages.map((page) =>
				page.html
					? { ...page, html: remapPageLinkNumbers(page.html, sourceStarts) }
					: page,
			),
		}));
	}

	return {
		async render(doc) {
			return {
				...doc,
				pages: (await renderAll(doc)).flatMap((source) => source.pages),
			};
		},
		async renderPages(doc, paths) {
			const rendered = await renderAll(doc);
			if (rendered.some((source) => source.pages.length > 1)) {
				return {
					flowed: true,
					pages: rendered
						.flatMap((source) => source.pages)
						.map((page, index) => ({
							index,
							id: page.id,
							name: page.name,
							html: page.html,
						})),
				};
			}
			return {
				flowed: false,
				pages: rendered.flatMap((source, index) => {
					const affected =
						paths.includes("") ||
						source.dependencies.some((dependency) =>
							paths.some((path) => jsonPointersIntersect(path, dependency)),
						);
					return affected ? [{ index, html: source.pages[0]?.html }] : [];
				}),
			};
		},
		async clientView(doc) {
			const state = await stateView(doc);
			return {
				schema: state.current.schema,
				data: state.current.data,
				revision: state.current.revision,
				createdAt: state.current.createdAt,
				templates: Object.fromEntries(
					doc.pages.flatMap((page) => {
						if (page.html) return [[page.id, page.html]];
						if (page.jsonForms)
							return [
								[
									page.id,
									renderDocumentStatePage(page, state.current.data, {
										schema: state.current.schema,
									}).html,
								],
							];
						return [];
					}),
				),
			};
		},
	};
}
