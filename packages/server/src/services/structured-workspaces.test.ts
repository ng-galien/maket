import { DatabaseSync } from "node:sqlite";
import { createDocument } from "@maket/store";
import { createSQLiteStore } from "@maket/store-sqlite";
import { parseHTML } from "linkedom";
import { describe, expect, it, vi } from "vitest";
import { createBus } from "./bus.js";
import { createDocumentStateMutations } from "./document-state-mutations.js";
import { createDocumentStates } from "./document-states.js";
import { createDocuments } from "./documents.js";
import { createItemSources } from "./item-sources/item-sources.js";
import { createItemWindows, type ItemWindows } from "./item-windows.js";
import {
	createStructuredWorkspaces,
	isStructuredWorkspaceRefusal,
	type StructuredWorkspaces,
	type StructuredWorkspacesDeps,
} from "./structured-workspaces.js";

const taskSchema = {
	type: "object",
	properties: {
		kind: { const: "task" },
		title: { type: "string" },
		done: { type: "boolean" },
		id: { type: "string" },
	},
	required: ["kind", "title", "done", "id"],
	additionalProperties: false,
};

const decisionSchema = {
	type: "object",
	properties: {
		kind: { const: "decision" },
		title: { type: "string" },
		outcome: { type: "string" },
		id: { type: "string" },
	},
	required: ["kind", "title", "outcome", "id"],
	additionalProperties: false,
};

const dataSchema = {
	$defs: { task: taskSchema, decision: decisionSchema },
	oneOf: [{ $ref: "#/$defs/task" }, { $ref: "#/$defs/decision" }],
};

async function fixture(path = ":memory:") {
	const store = createSQLiteStore(path);
	const bus = createBus();
	const documents = createDocuments({ store });
	const template = createDocument({
		name: "Task template",
		canvas: {
			format: "A4",
			orientation: "portrait",
			w: 210,
			h: 297,
			bg: "#fff",
		},
		pages: [
			{
				name: "Task",
				elements: [],
				html: '<h1 data-id="title">{{ state.title }}</h1>',
			},
		],
	});
	const collectionTemplate = createDocument({
		name: "Collection template",
		canvas: template.canvas,
		pages: [
			{
				name: "Collection",
				elements: [],
				html: '<main data-id="collection"><section data-maket-structured-items="task"></section></main>',
			},
		],
	});
	for (const document of [template, collectionTemplate]) {
		await documents.create(document);
	}
	const documentStates = createDocumentStates({ store, documents, bus });
	const workspaces = structuredWorkspacesWithSources({
		store,
		documents,
		documentStates,
		bus,
	});
	const workspace = await workspaces.create({
		name: "Delivery",
		dataSchema,
		representationSchema: {
			version: 1,
			collections: {
				backlog: {
					name: "Backlog",
					identity: "/id",
					collectionTemplateDocumentId: collectionTemplate.name,
					bindings: {
						task: {
							schemaPath: "/$defs/task",
							detailTemplateDocumentId: template.name,
						},
					},
				},
			},
		},
	});
	return {
		store,
		bus,
		documents,
		documentStates,
		workspaces,
		template,
		collectionTemplate,
		workspace,
	};
}

async function addTask(
	workspaces: ReturnType<typeof createStructuredWorkspaces>,
) {
	return await workspaces.addItem({
		workspace: "Delivery",
		itemId: "task-1",
		collectionId: "backlog",
		bindingId: "task",
		documentName: "Ship the release",
		data: { id: "task-1", kind: "task", title: "Ship", done: false },
	});
}

describe("StructuredWorkspaces item names and missing data", () => {
	it("reports in check a document that holds the name reserved for an item", async () => {
		const { store, documents, workspaces } = await fixture();
		await addTask(workspaces);
		expect((await workspaces.check("Delivery")).findings).not.toContainEqual(
			expect.objectContaining({ path: 'item "task-1"', severity: "error" }),
		);
		const intruder = createDocument({
			name: "Ship the release",
			canvas: {
				format: "A4",
				orientation: "portrait",
				w: 210,
				h: 297,
				bg: "#fff",
			},
		});
		await documents.create(intruder);

		expect(await workspaces.check("Delivery")).toMatchObject({
			verdict: "not ready",
		});
		expect((await workspaces.check("Delivery")).findings).toContainEqual({
			severity: "error",
			object: "item",
			collection: "backlog",
			path: 'item "task-1"',
			message:
				'Document "Ship the release" holds the name reserved for the document of item "task-1", so the item can be neither opened nor exported.',
			fix: 'Rename the document "Ship the release"; the name stays reserved for the item.',
			next: "maket_doc action=rename doc=Ship the release name=<new name>",
		});
		await store.close();
	});

	it("keeps listing, rendering and checking a workspace whose item row has no data, and repairs it by update_item", async () => {
		const path = `file:missing-data-${Date.now()}?mode=memory&cache=shared`;
		const raw = new DatabaseSync(path);
		const { store, workspaces, workspace } = await fixture(path);
		await addTask(workspaces);
		await workspaces.addItem({
			workspace: "Delivery",
			itemId: "task-2",
			collectionId: "backlog",
			bindingId: "task",
			documentName: "Write the notes",
			data: { id: "task-2", kind: "task", title: "Notes", done: false },
		});
		raw.exec(
			"UPDATE structured_workspace_items SET data = NULL WHERE id = 'task-1'",
		);

		const view = (await workspaces.listViews()).find(
			(candidate) => candidate.id === workspace.id,
		);
		expect(view?.integrity.status).toBe("ready");
		expect(view?.itemCounts).toMatchObject({ backlog: 2 });
		const listed = await (
			await createItemSources({
				bus: createBus(),
				documents: createDocuments({ store }),
				store,
			}).sourceFor(workspace.id)
		).list({ collectionId: "backlog", limit: 10 });
		expect(listed.items[0]).toMatchObject({
			id: "task-1",
			fields: {},
			issues: [{ path: "", rule: "missing", message: "Item data is missing" }],
		});
		expect(
			(await workspaces.renderCollection(workspace.id, "backlog")).pages,
		).toHaveLength(1);
		expect((await workspaces.check("Delivery")).findings).toContainEqual(
			expect.objectContaining({
				path: 'item "task-1"',
				message: 'Item "task-1" has no data in its source.',
			}),
		);

		await workspaces.updateItem("Delivery", "task-1", 1, {
			id: "task-1",
			kind: "task",
			title: "Ship again",
			done: false,
		});
		const titles: unknown[] = [];
		for (const id of ["task-1", "task-2"])
			titles.push((await workspaces.getItem(workspace.id, id))?.data.title);
		expect(titles).toEqual(["Ship again", "Notes"]);
		await store.close();
		raw.close();
	});
});

describe("StructuredWorkspaces", () => {
	it("persists normalized template references and instantiates a real state document", async () => {
		const {
			store,
			documents,
			documentStates,
			workspaces,
			template,
			workspace,
		} = await fixture();
		expect(
			workspace.representationSchema.collections.backlog?.bindings.task
				?.detailTemplateDocumentId,
		).toBe(template.id);
		const collectionDocument = (await workspaces.get("Delivery"))
			?.collectionDocuments[0];
		expect(collectionDocument).toMatchObject({
			collectionId: "backlog",
			documentName: "Delivery — Backlog",
		});
		expect(
			await documents.resolveOrLoad(collectionDocument?.documentName ?? ""),
		).toMatchObject({
			dataModel: "state",
			meta: {
				structuredWorkspace: {
					role: "collection",
					workspaceId: workspace.id,
					collectionId: "backlog",
				},
			},
		});
		expect(
			(await documentStates.get(collectionDocument?.documentName ?? ""))
				?.current,
		).toMatchObject({ revision: 1, data: {} });

		const item = await addTask(workspaces);
		expect(await documents.resolveOrLoad(item.documentName)).toBeNull();
		expect(
			await store.loadStructuredWorkspaceItem(workspace.id, "task-1"),
		).toMatchObject({
			documentName: "Ship the release",
			documentId: item.documentId,
			revision: 1,
			data: { kind: "task", title: "Ship", done: false },
		});
		const document = await workspaces.openItem(workspace.id, item.documentName);
		expect(document).toBe(await documents.resolveOrLoad(item.documentName));
		expect(document).toMatchObject({
			id: item.documentId,
			name: "Ship the release",
			category: "Structured Workspaces/Delivery",
			dataModel: "state",
			meta: {
				structuredWorkspace: {
					role: "item",
					workspaceId: workspace.id,
					collectionId: "backlog",
					itemId: "task-1",
					bindingId: "task",
				},
			},
		});
		expect(document?.pages[0]?.provenance).toEqual({
			kind: "template",
			workspaceId: workspace.id,
			templateDocumentId: template.id,
			templatePageId: template.pages[0]?.id,
		});
		expect(
			(await documentStates.get(item.documentName))?.current,
		).toMatchObject({
			revision: 1,
			schema: taskSchema,
			data: { kind: "task", title: "Ship", done: false },
		});
		expect(
			await store.loadOpenedStructuredWorkspaceItems(workspace.id),
		).toEqual([
			expect.objectContaining({
				id: "task-1",
				collectionId: "backlog",
				bindingId: "task",
				documentId: document?.id,
			}),
		]);
		await store.close();
	});

	it("validates an item against both the workspace union and its concrete binding", async () => {
		const { store, workspaces } = await fixture();
		await expect(
			workspaces.addItem({
				workspace: "Delivery",
				collectionId: "backlog",
				bindingId: "task",
				documentName: "Wrong binding",
				data: {
					id: "choice",
					kind: "decision",
					title: "Choose",
					outcome: "Go",
				},
			}),
		).rejects.toThrow(/Invalid item data/);
		expect((await workspaces.get("Delivery"))?.itemCounts.backlog).toBe(0);
		await store.close();
	});

	it("composes a collection page from item data and its compact template", async () => {
		const { store, documents, workspaces, template, workspace } =
			await fixture();
		const board = createDocument({
			name: "Delivery board",
			canvas: template.canvas,
			pages: [
				{
					name: "Board",
					elements: [],
					html: '<main data-id="board"><section data-maket-structured-items="task"></section></main>',
				},
			],
		});
		const compact = createDocument({
			name: "Task compact",
			canvas: template.canvas,
			pages: [
				{
					name: "Card",
					elements: [],
					html: '<article data-id="compact" data-maket-compact-root><h2 data-id="title">{{ state.title }}</h2><button data-id="open" type="button" data-maket-action="open-document">Open</button></article>',
				},
			],
		});
		for (const document of [board, compact]) {
			await documents.create(document);
		}
		await workspaces.updateDefinition({
			workspace: workspace.name,
			expectedRevision: 1,
			representationSchema: {
				version: 1,
				collections: {
					backlog: {
						name: "Backlog",
						collectionTemplateDocumentId: board.name,
						bindings: {
							task: {
								schemaPath: "/$defs/task",
								compactTemplateDocumentId: compact.name,
								detailTemplateDocumentId: template.name,
							},
						},
					},
				},
			},
		});
		const item = await addTask(workspaces);

		const rendered = await workspaces.renderCollection(workspace.id, "backlog");
		expect(rendered.name).toBe("Delivery — Backlog");
		expect(rendered.meta.structuredWorkspace).toEqual({
			role: "collection",
			workspaceId: workspace.id,
			collectionId: "backlog",
		});
		expect(rendered.pages[0]?.html).toContain("Ship");
		expect(rendered.pages[0]?.html).toContain(
			`data-maket-document="${item.documentName}"`,
		);
		expect(rendered.pages[0]?.html).toContain(
			'data-maket-action="open-document"',
		);
		expect(rendered.pages[0]?.html).not.toContain("{{ state.title }}");
		await store.close();
	});

	it.each(["HTML", "SVG"] as const)(
		"composes a clickable SVG compact card in an %s collection slot, including cached renders",
		async (destination) => {
			const { store, documents, workspaces, template, workspace } =
				await fixture();
			const board = createDocument({
				name: "SVG collection",
				canvas: template.canvas,
				pages: [
					{
						name: "Map",
						elements: [],
						html:
							destination === "SVG"
								? '<svg data-id="map" viewBox="0 0 240 120"><g data-maket-structured-items="task"></g></svg>'
								: '<main data-id="map"><section data-maket-structured-items="task"></section></main>',
					},
				],
			});
			const compact = createDocument({
				name: "SVG compact",
				canvas: template.canvas,
				pages: [
					{
						name: "Card",
						elements: [],
						html: `<style>.card-label { font-weight: 600 }</style><svg viewBox="0 0 240 120" ${destination === "HTML" ? 'data-maket-compact-root data-id="compact"' : ""}><g ${destination === "SVG" ? 'data-maket-compact-root data-id="compact"' : ""}><rect data-id="shape" width="200" height="80" /><text data-id="title" class="card-label" x="10" y="25">{{ state.title }}</text></g></svg>`,
					},
				],
			});
			for (const document of [board, compact]) {
				await documents.create(document);
			}
			await workspaces.updateDefinition({
				workspace: workspace.name,
				expectedRevision: 1,
				representationSchema: {
					version: 1,
					collections: {
						backlog: {
							name: "Backlog",
							collectionTemplateDocumentId: board.name,
							bindings: {
								task: {
									schemaPath: "/$defs/task",
									compactTemplateDocumentId: compact.name,
									detailTemplateDocumentId: template.name,
								},
							},
						},
					},
				},
			});
			const item = await addTask(workspaces);
			for (let pass = 0; pass < 2; pass += 1) {
				const rendered = await workspaces.renderCollection(
					workspace.id,
					"backlog",
				);
				const dom = parseHTML(
					`<html><body>${rendered.pages[0]?.html}</body></html>`,
				).document;
				const action = dom.querySelector('[data-maket-action="open-document"]');
				expect(action?.tagName.toLowerCase()).toBe(
					destination === "SVG" ? "g" : "article",
				);
				expect(action?.namespaceURI).toBe(
					destination === "SVG"
						? "http://www.w3.org/2000/svg"
						: "http://www.w3.org/1999/xhtml",
				);
				expect(action?.getAttribute("data-maket-document")).toBe(
					item.documentName,
				);
				expect(action?.getAttribute("role")).toBe("button");
				expect(action?.getAttribute("tabindex")).toBe("0");
				expect(action?.querySelector("text")?.textContent).toBe("Ship");
				expect(dom.querySelectorAll("svg article")).toHaveLength(0);
				expect(dom.querySelector("style")?.textContent).toContain("card-label");
				expect(rendered.meta.structuredWorkspace).toMatchObject({
					role: "collection",
					workspaceId: workspace.id,
					collectionId: "backlog",
				});
			}
			if (destination === "SVG") {
				const page = compact.pages[0];
				if (!page) throw new Error("SVG compact page missing.");
				const svgHtml = page.html;
				page.html =
					'<article data-id="compact" data-maket-compact-root>HTML card</article>';
				await expect(
					workspaces.renderCollection(workspace.id, "backlog"),
				).rejects.toThrow("SVG collection slots require an SVG compact root.");
				page.html = svgHtml;
				const current = await workspaces.get(workspace.name);
				if (!current) throw new Error("SVG workspace missing.");
				const representationSchema = structuredClone(
					current.representationSchema,
				);
				const collection = representationSchema.collections.backlog;
				if (!collection) throw new Error("SVG collection missing.");
				collection.groupBy = "/kind";
				const updated = await workspaces.updateDefinition({
					workspace: workspace.name,
					expectedRevision: current.revision,
					representationSchema,
					allowIncomplete: true,
				});
				expect(updated.integrity).toMatchObject({
					status: "incomplete",
					issues: [
						expect.stringContaining(
							"explicit SVG groups instead of automatic groupBy",
						),
					],
				});
				expect((await workspaces.get(workspace.id))?.integrity).toEqual(
					updated.integrity,
				);
				expect(updated.collectionDocuments).toEqual([]);
			} else {
				const page = compact.pages[0];
				if (!page) throw new Error("SVG compact page missing.");
				page.html =
					'<svg><g data-id="compact" data-maket-compact-root><text>Invalid detached SVG card</text></g></svg>';
				const view = await workspaces.get(workspace.id);
				expect(view?.integrity).toMatchObject({
					status: "incomplete",
					issues: [
						expect.stringContaining(
							"HTML collection slots require a complete svg compact root",
						),
					],
				});
				await expect(
					workspaces.renderCollection(workspace.id, "backlog"),
				).rejects.toThrow(
					"HTML collection slots require a complete svg compact root",
				);
			}
			await store.close();
		},
	);

	it("updates item data with optimistic revisions", async () => {
		const { store, workspaces, workspace } = await fixture();
		await addTask(workspaces);
		const fieldsOf = async () =>
			(await windowsOf(workspaces).current(workspace.id, "backlog")).items.map(
				(item) => [item.revision, item.fields],
			);
		expect(await fieldsOf()).toEqual([
			["1", { id: "task-1", title: "Ship", done: false }],
		]);
		await expect(
			workspaces.updateItem("Delivery", "task-1", 1, {
				id: "task-1",
				kind: "task",
				title: "Ship now",
				done: true,
			}),
		).resolves.toMatchObject({
			dataRevision: 2,
			data: { kind: "task", title: "Ship now", done: true },
		});
		expect(
			await store.loadStructuredWorkspaceItem(workspace.id, "task-1"),
		).toMatchObject({
			revision: 2,
			data: { kind: "task", title: "Ship now", done: true },
		});
		expect(await fieldsOf()).toEqual([
			["2", { id: "task-1", title: "Ship now", done: true }],
		]);
		await expect(
			workspaces.updateItem("Delivery", "task-1", 1, {
				id: "task-1",
				kind: "task",
				title: "Stale",
				done: false,
			}),
		).rejects.toThrow(
			"Document state revision conflict: expected 1, current 2.",
		);
		expect(
			await store.loadStructuredWorkspaceItem(workspace.id, "task-1"),
		).toMatchObject({ revision: 2, data: { title: "Ship now" } });
		await store.close();
	});

	it("cascades generic live-document updates into the collection state", async () => {
		const { store, bus, documents, documentStates, workspaces, workspace } =
			await fixture();
		const mutations = createDocumentStateMutations({
			documentStates,
			documents,
			store,
			structuredWorkspaces: workspaces,
		});
		const item = await addTask(workspaces);
		await workspaces.openItem(workspace.id, item.documentName);
		const collectionDocument = (await workspaces.get("Delivery"))
			?.collectionDocuments[0]?.documentName;
		const changed = vi.fn();
		const sourceChanged = vi.fn();
		bus.on("structured-workspace:changed", changed);
		bus.on("structured-workspace:source-changed", sourceChanged);

		await expect(
			mutations.update(item.documentName, 1, {
				id: "task-1",
				kind: "task",
				title: "Ship from live controls",
				done: true,
			}),
		).resolves.toMatchObject({
			revision: 2,
			data: { title: "Ship from live controls" },
		});

		expect(
			(await documentStates.get(collectionDocument ?? ""))?.current.data,
		).toEqual({});
		expect(
			(await windowsOf(workspaces).current(workspace.id, "backlog")).items[0]
				?.fields,
		).toMatchObject({ title: "Ship from live controls", done: true });
		expect(sourceChanged).toHaveBeenCalledWith({
			workspaceId: workspace.id,
			scope: "item",
			itemId: "task-1",
		});
		expect(changed).not.toHaveBeenCalled();
		expect(await workspaces.getItem(workspace.id, "task-1")).toMatchObject({
			dataRevision: 2,
			data: { title: "Ship from live controls" },
		});
		expect(
			await store.loadStructuredWorkspaceItem(workspace.id, "task-1"),
		).toMatchObject({
			revision: 2,
			data: { title: "Ship from live controls" },
		});
		expect(await documentStates.history(item.documentName)).toEqual([
			expect.objectContaining({
				revision: 2,
				data: {
					id: "task-1",
					kind: "task",
					title: "Ship from live controls",
					done: true,
				},
			}),
		]);
		await store.close();
	});

	it("updates schemas and template bindings with workspace revision control", async () => {
		const {
			store,
			documents,
			documentStates,
			workspaces,
			collectionTemplate,
			workspace,
		} = await fixture();
		const item = await addTask(workspaces);
		await workspaces.openItem(workspace.id, item.documentName);
		const alternate = createDocument({
			name: "Alternate task template",
			canvas: {
				format: "A4",
				orientation: "portrait",
				w: 210,
				h: 297,
				bg: "#fff",
			},
			pages: [
				{
					name: "Alternate",
					elements: [],
					html: "<h2>Alternate {{ state.title }}</h2>",
				},
			],
		});
		await documents.create(alternate);

		const represented = await workspaces.updateDefinition({
			workspace: "Delivery",
			expectedRevision: 1,
			representationSchema: {
				version: 1,
				collections: {
					backlog: {
						name: "Backlog",
						collectionTemplateDocumentId: collectionTemplate.name,
						bindings: {
							task: {
								schemaPath: "/$defs/task",
								detailTemplateDocumentId: alternate.name,
							},
						},
					},
				},
			},
		});
		expect(represented.revision).toBe(2);
		expect(
			(await documents.resolveOrLoad(item.documentName))?.pages[0]?.html,
		).toContain("Alternate");
		expect(
			(await documentStates.get(item.documentName))?.current.revision,
		).toBe(1);

		const expandedTaskSchema = {
			...taskSchema,
			properties: {
				...taskSchema.properties,
				priority: { type: "number" },
			},
		};
		const schemaUpdated = await workspaces.updateDefinition({
			workspace: "Delivery",
			expectedRevision: 2,
			dataSchema: {
				$defs: { task: expandedTaskSchema, decision: decisionSchema },
				oneOf: [{ $ref: "#/$defs/task" }, { $ref: "#/$defs/decision" }],
			},
		});
		expect(schemaUpdated.revision).toBe(3);
		expect(
			(await documentStates.get(item.documentName))?.current,
		).toMatchObject({
			revision: 1,
			schema: expandedTaskSchema,
			data: { kind: "task", title: "Ship", done: false },
		});
		expect(await documentStates.history(item.documentName)).toHaveLength(1);
		expect(
			(await store.loadStructuredWorkspaceItem(workspace.id, "task-1"))
				?.revision,
		).toBe(1);
		await expect(
			workspaces.updateDefinition({
				workspace: "Delivery",
				expectedRevision: 2,
				representationSchema: represented.representationSchema,
			}),
		).rejects.toThrow(/expected 2, current 3/);
		await store.close();
	});

	it("rejects removing a binding that is still used by an item", async () => {
		const { store, workspaces } = await fixture();
		await addTask(workspaces);
		await expect(
			workspaces.updateDefinition({
				workspace: "Delivery",
				expectedRevision: 1,
				representationSchema: {
					version: 1,
					collections: {
						backlog: {
							name: "Backlog",
							collectionTemplateDocumentId: "Collection template",
							bindings: {
								other: {
									schemaPath: "/$defs/decision",
									detailTemplateDocumentId: "Task template",
								},
							},
						},
					},
				},
			}),
		).rejects.toThrow(/binding "backlog\.task" is required by item "task-1"/);
		expect((await workspaces.get("Delivery"))?.revision).toBe(1);
		await store.close();
	});

	it("synchronizes template pages and preserves instance-owned pages", async () => {
		const {
			store,
			bus,
			documents,
			workspaces,
			template,
			collectionTemplate,
			workspace,
		} = await fixture();
		const loaded = vi.fn();
		bus.on("document:loaded", loaded);
		const item = await addTask(workspaces);
		const document = await workspaces.openItem(workspace.id, item.documentName);
		if (!document) throw new Error("Instantiated document missing.");
		const collectionDocumentName = (await workspaces.get("Delivery"))
			?.collectionDocuments[0]?.documentName;
		const collectionDocument = collectionDocumentName
			? await documents.resolveOrLoad(collectionDocumentName)
			: null;
		if (!collectionDocument)
			throw new Error("Instantiated collection document missing.");
		const originalTemplatePageId = document.pages[0]?.id;
		document.pages.push({
			id: "local-page",
			name: "Notes",
			elements: [],
			html: "<p>Local notes</p>",
			provenance: { kind: "instance", workspaceId: workspace.id },
		});
		await documents.change(document.name, () => undefined);
		collectionDocument.pages.push({
			id: "collection-local-page",
			name: "Collection notes",
			elements: [],
			html: "<p>Collection notes</p>",
			provenance: { kind: "instance", workspaceId: workspace.id },
		});
		await documents.change(collectionDocument.name, () => undefined);

		if (!template.pages[0]) throw new Error("Template page missing.");
		template.pages[0].html = '<h1 data-id="title">Task: {{ state.title }}</h1>';
		template.pages.push({
			id: "template-page-2",
			name: "Status",
			elements: [],
			html: "<p>{{ state.done }}</p>",
		});
		await documents.change(template.name, () => undefined);
		if (!collectionTemplate.pages[0])
			throw new Error("Collection template page missing.");
		collectionTemplate.pages[0].html =
			'<main data-id="collection-updated"><section data-maket-structured-items="task"></section></main>';
		collectionTemplate.pages.push({
			id: "collection-template-page-2",
			name: "Summary",
			elements: [],
			html: "<p>Collection summary</p>",
		});
		await documents.change(collectionTemplate.name, () => undefined);

		expect(await workspaces.syncTemplates("Delivery")).toBe(2);
		expect(document.pages).toHaveLength(3);
		expect(document.pages[0]).toMatchObject({
			id: originalTemplatePageId,
			html: '<h1 data-id="title">Task: {{ state.title }}</h1>',
			provenance: { kind: "template" },
		});
		expect(document.pages[1]).toMatchObject({
			name: "Status",
			provenance: { kind: "template", templatePageId: "template-page-2" },
		});
		expect(document.pages[2]).toMatchObject({
			id: "local-page",
			html: "<p>Local notes</p>",
			provenance: { kind: "instance" },
		});
		expect(collectionDocument.pages).toHaveLength(3);
		expect(collectionDocument.pages[0]).toMatchObject({
			html: '<main data-id="collection-updated"><section data-maket-structured-items="task"></section></main>',
			provenance: { kind: "template" },
		});
		expect(collectionDocument.pages[2]).toMatchObject({
			id: "collection-local-page",
			html: "<p>Collection notes</p>",
			provenance: { kind: "instance" },
		});
		expect(loaded).toHaveBeenCalledWith({ docName: document.name });
		await store.close();
	});

	it("rejects an incompatible template update without changing the instance", async () => {
		const { store, documents, workspaces, template, workspace } =
			await fixture();
		const item = await addTask(workspaces);
		const document = await workspaces.openItem(workspace.id, item.documentName);
		if (!document || !template.pages[0]) throw new Error("Fixture incomplete.");
		const previous = structuredClone(document.pages);
		template.pages[0].html =
			'<input type="text" data-maket-bind="state.missing">';
		await documents.change(template.name, () => undefined);

		await expect(workspaces.syncTemplates("Delivery")).rejects.toThrow(
			/not declared/,
		);
		expect(document.pages).toEqual(previous);
		expect((await store.loadOne(document.name))?.pages).toEqual(previous);
		await store.close();
	});

	it("deletes the item and its instantiated document together", async () => {
		const { store, bus, documents, documentStates, workspaces, workspace } =
			await fixture();
		const item = await addTask(workspaces);
		const document = await workspaces.openItem(workspace.id, item.documentName);
		expect(document?.id).toBe(item.documentId);
		const collectionDocument = (await workspaces.get("Delivery"))
			?.collectionDocuments[0]?.documentName;
		const deletedDocuments = vi.fn();
		bus.on("document:deleted", deletedDocuments);
		await expect(workspaces.deleteItem("Delivery", "task-1")).resolves.toBe(
			true,
		);
		expect(await documents.resolveOrLoad(item.documentName)).toBeNull();
		expect(await store.loadOne(item.documentName)).toBeNull();
		expect(
			await store.loadStructuredWorkspaceItem(workspace.id, "task-1"),
		).toBeNull();
		expect(deletedDocuments).toHaveBeenCalledWith({
			docName: item.documentName,
		});
		expect((await workspaces.get("Delivery"))?.itemCounts.backlog).toBe(0);
		expect(
			(await windowsOf(workspaces).current(workspace.id, "backlog")).items,
		).toEqual([]);
		expect(
			(await documentStates.get(collectionDocument ?? ""))?.current.data,
		).toEqual({});

		const unopened = await addTask(workspaces);
		await expect(workspaces.deleteItem("Delivery", "task-1")).resolves.toBe(
			true,
		);
		expect(await documents.resolveOrLoad(unopened.documentName)).toBeNull();
		expect(
			await store.loadStructuredWorkspaceItem(workspace.id, "task-1"),
		).toBeNull();
		expect(deletedDocuments).toHaveBeenCalledTimes(1);
		await store.close();
	});

	it("keeps incomplete Workspaces visible while withholding projections", async () => {
		const { store, documents, documentStates, bus } = await fixture();
		const workspaces = structuredWorkspacesWithSources({
			store,
			documents,
			documentStates,
			bus,
		});
		const incomplete = await workspaces.create({
			name: "Needs templates",
			allowIncomplete: true,
			dataSchema: { properties: { id: { type: "string" } }, required: ["id"] },
			representationSchema: {
				version: 1,
				collections: {
					missing: {
						identity: "/id",
						name: "Missing",
						collectionTemplateDocumentId: "missing-collection",
						bindings: {
							item: {
								schemaPath: "",
								detailTemplateDocumentId: "missing-detail",
							},
						},
					},
				},
			},
		});

		const view = await workspaces.get(incomplete.id);
		expect(view?.integrity).toMatchObject({ status: "incomplete" });
		expect(view?.integrity.issues).toEqual(
			expect.arrayContaining([
				'Template document "missing-collection" was not found.',
				'Template document "missing-detail" was not found.',
			]),
		);
		expect(view?.collectionDocuments).toEqual([]);
		expect(
			(await workspaces.list()).map((workspace) => workspace.id),
		).toContain(incomplete.id);
		await expect(
			workspaces.addItem({
				workspace: incomplete.id,
				collectionId: "missing",
				bindingId: "item",
				documentName: "Blocked projection",
				data: {},
			}),
		).rejects.toThrow(/is incomplete/);
		await store.close();
	});

	it("renames by stable identity without regenerating documents", async () => {
		const { store, documents, documentStates, workspaces, workspace } =
			await fixture();
		const item = await addTask(workspaces);
		const itemDocument = await workspaces.openItem(
			workspace.id,
			item.documentName,
		);
		const collection = (await workspaces.get(workspace.id))
			?.collectionDocuments[0];
		if (!itemDocument || !collection) throw new Error("Fixture incomplete.");
		const collectionDocument = await documents.resolveOrLoad(
			collection.documentName,
		);
		if (!collectionDocument) throw new Error("Collection document missing.");
		const itemPageIds = itemDocument.pages.map((page) => page.id);
		const itemHistory = await documentStates.history(item.documentName);
		await store.saveAnnotation({
			id: "collection-note",
			docName: collectionDocument.name,
			type: "note",
			text: "Keep",
			ts: 1,
		});

		const renamed = await workspaces.rename(workspace.id, "Operations", 1);

		expect(renamed).toMatchObject({
			id: workspace.id,
			name: "Operations",
			revision: 2,
		});
		expect(await documents.resolveOrLoad(item.documentName)).toMatchObject({
			id: itemDocument.id,
			name: "Ship the release",
			category: "Structured Workspaces/Operations",
		});
		expect(itemDocument.pages.map((page) => page.id)).toEqual(itemPageIds);
		expect(await documentStates.history(item.documentName)).toEqual(
			itemHistory,
		);
		expect(collectionDocument.id).toBe(collection.documentId);
		expect(collectionDocument.name).toBe("Operations — Backlog");
		expect(collectionDocument.category).toBe(
			"Structured Workspaces/Operations",
		);
		expect(await store.loadAnnotations()).toEqual([
			expect.objectContaining({
				id: "collection-note",
				docName: "Operations — Backlog",
			}),
		]);
		expect(await workspaces.get("Delivery")).toBeNull();
		expect((await workspaces.get(workspace.id))?.name).toBe("Operations");
		await store.close();
	});

	it("deletes the aggregate cascade without touching global resources", async () => {
		const { store, documents, workspaces, workspace, template } =
			await fixture();
		const item = await addTask(workspaces);
		const itemDocumentId = (
			await workspaces.openItem(workspace.id, item.documentName)
		)?.id;
		expect(itemDocumentId).toBe(item.documentId);
		const collection = (await workspaces.get(workspace.id))
			?.collectionDocuments[0];
		if (!collection) throw new Error("Collection document missing.");
		const free = createDocument({ name: "Free", canvas: template.canvas });
		await store.saveCharte({ name: "Global brand", tokens: {} });
		await documents.create(free);
		await store.saveAnnotation({
			id: "owned-note",
			docName: item.documentName,
			type: "note",
			text: "Remove me",
			ts: 1,
		});
		await store.saveAnnotation({
			id: "template-note",
			docName: template.name,
			type: "note",
			text: "Remove template note",
			ts: 2,
		});
		await store.saveAnnotation({
			id: "collection-note",
			docName: collection.documentName,
			type: "note",
			text: "Remove collection note",
			ts: 3,
		});
		await store.saveAnnotation({
			id: "free-note",
			docName: free.name,
			type: "note",
			text: "Keep me",
			ts: 4,
		});

		const deleted = await workspaces.delete(workspace.id);

		expect(deleted).toEqual(
			expect.arrayContaining([
				template.name,
				item.documentName,
				collection.documentName,
			]),
		);
		expect(await workspaces.get(workspace.id)).toBeNull();
		expect(await documents.resolveOrLoad(template.name)).toBeNull();
		expect(await documents.resolveOrLoad(item.documentName)).toBeNull();
		expect(
			itemDocumentId ? await store.loadDocumentState(itemDocumentId) : null,
		).toBeNull();
		expect(
			await store.loadStructuredWorkspaceItem(workspace.id, "task-1"),
		).toBeNull();
		expect(await store.loadAnnotations()).toEqual([
			expect.objectContaining({ id: "free-note", docName: free.name }),
		]);
		expect(await documents.resolveOrLoad(free.name)).toMatchObject({
			id: free.id,
		});
		expect(await store.loadCharte("Global brand")).toEqual({
			name: "Global brand",
			tokens: {},
		});
		await store.close();
	});

	it("renames around a taken collection document name with a deterministic suffix, leaving the other document untouched", async () => {
		const { store, documents, workspaces, workspace, template } =
			await fixture();
		const collision = createDocument({
			name: "Operations — Backlog",
			canvas: template.canvas,
		});
		await documents.create(collision);

		const renamed = await workspaces.rename(workspace.id, "Operations", 1);
		expect(renamed).toMatchObject({ name: "Operations", revision: 2 });
		expect(renamed.collectionDocuments[0]?.documentName).toBe(
			"Operations — Backlog 2",
		);
		expect((await documents.resolveOrLoad("Operations — Backlog"))?.id).toBe(
			collision.id,
		);
		expect(await documents.resolveOrLoad("Delivery — Backlog")).toBeNull();
		await store.close();
	});
});

describe("StructuredWorkspaces grouped collection pages", () => {
	async function groupedFixture(
		grouping: {
			groupBy?: string;
			groupOrder?: string[];
			pageSize?: number;
			sortBy?: string;
			sortDirection?: "ascending" | "descending";
		},
		layout: {
			auto?: boolean;
			pageFlow?: StructuredWorkspacesDeps["pageFlow"];
		} = {},
	) {
		const store = createSQLiteStore(":memory:");
		const bus = createBus();
		const documents = createDocuments({ store });
		const canvas = {
			format: "A4" as const,
			orientation: "portrait" as const,
			w: 210,
			h: 297,
			bg: "#fff",
		};
		const detail = createDocument({
			name: "Project detail",
			canvas,
			pages: [
				{ name: "Detail", elements: [], html: "<h1>{{ state.title }}</h1>" },
			],
		});
		const compact = createDocument({
			name: "Project card",
			canvas,
			pages: [
				{
					name: "Card",
					elements: [],
					html: '<article data-id="card" data-maket-compact-root><h2 data-id="title">{{ state.title }}</h2></article>',
				},
			],
		});
		const board = createDocument({
			name: "Project board",
			canvas: layout.auto ? { ...canvas, format: "AUTO", w: 80, h: 1 } : canvas,
			pages: [
				{
					name: "Index",
					elements: [],
					html: '<main data-id="index"><h1 data-id="heading">Projects</h1><section data-id="grid" data-maket-structured-items="project"></section></main>',
				},
			],
		});
		for (const document of [detail, compact, board]) {
			await documents.create(document);
		}
		const documentStates = createDocumentStates({ store, documents, bus });
		const workspaces = structuredWorkspacesWithSources({
			store,
			documents,
			documentStates,
			bus,
			pageFlow: layout.pageFlow,
		});
		const workspace = await workspaces.create({
			name: "Portfolio",
			allowIncomplete: true,
			dataSchema: {
				type: "object",
				properties: {
					id: { type: "string" },
					title: { type: "string" },
					status: { type: "string", enum: ["live", "paused", "dormant"] },
				},
				required: ["id", "title", "status"],
			},
			representationSchema: {
				version: 1,
				collections: {
					projects: {
						identity: "/id",
						name: "Projects",
						collectionTemplateDocumentId: board.name,
						bindings: {
							project: {
								schemaPath: "",
								compactTemplateDocumentId: compact.name,
								detailTemplateDocumentId: detail.name,
							},
						},
						...grouping,
					},
				},
			},
		});
		return { store, workspaces, workspace };
	}

	function statusOf(index: number): string {
		const slot = index % 8;
		return slot < 3 ? "live" : slot < 6 ? "paused" : "dormant";
	}

	async function addProjects(
		workspaces: ReturnType<typeof createStructuredWorkspaces>,
		count: number,
	) {
		for (let index = 0; index < count; index += 1) {
			await workspaces.addItem({
				workspace: "Portfolio",
				itemId: `project-${index}`,
				collectionId: "projects",
				bindingId: "project",
				documentName: `Project ${index}`,
				data: {
					id: `project-${index}`,
					title: `Project ${index}`,
					status: statusOf(index),
				},
			});
		}
	}

	function pageSummary(html: string | undefined) {
		const { document } = parseHTML(`<html><body>${html ?? ""}</body></html>`);
		return {
			headers: [
				...document.querySelectorAll("[data-maket-structured-group]"),
			].map(
				(header) =>
					`${header.getAttribute("data-maket-structured-group")}${header.hasAttribute("data-maket-structured-group-continued") ? "+" : ""}:${header.querySelector("[data-maket-structured-group-count]")?.textContent}`,
			),
			cards: [
				...document.querySelectorAll("[data-maket-structured-items] > article"),
			].map((card) => card.getAttribute("data-maket-document")),
			heading: document.querySelector('[data-id="heading"]')?.textContent,
		};
	}

	it("lays out 80 items group by group and flows them onto further pages", async () => {
		const { store, workspaces, workspace } = await groupedFixture({
			groupBy: "/status",
			groupOrder: ["dormant", "live"],
			pageSize: 24,
		});
		await addProjects(workspaces, 80);

		const firstBatch = (
			await workspaces.renderCollection(workspace.id, "projects")
		).pages.map((page) => pageSummary(page.html));
		expect(firstBatch.map((page) => page.headers)).toEqual([
			["dormant:20", "live:30"],
			["live+:30"],
			["live+:30"],
		]);
		expect(firstBatch.map((page) => page.cards.length)).toEqual([24, 24, 2]);
		const windows = windowsOf(workspaces);
		const { next } = await windows.current(workspace.id, "projects");
		expect(next).toEqual(expect.any(String));
		await windows.query(workspace.id, "projects", { cursor: next });

		const rendered = await workspaces.renderCollection(
			workspace.id,
			"projects",
		);
		const pages = rendered.pages.map((page) => pageSummary(page.html));

		const firstPageId = rendered.pages[0]?.id;
		expect(rendered.pages.map((page) => [page.id, page.name])).toEqual([
			[firstPageId, "Index"],
			[`${firstPageId}~2`, "Index (2)"],
			[`${firstPageId}~3`, "Index (3)"],
			[`${firstPageId}~4`, "Index (4)"],
		]);
		expect(pages.map((page) => page.headers)).toEqual([
			["dormant:20", "live:30"],
			["live+:30"],
			["live+:30", "paused:30"],
			["paused+:30"],
		]);
		expect(pages.map((page) => page.cards.length)).toEqual([24, 24, 24, 8]);
		expect(pages.every((page) => page.heading === "Projects")).toBe(true);
		const placed = pages.flatMap((page) => page.cards);
		expect(new Set(placed).size).toBe(80);
		expect(
			placed.slice(0, 20).every((name) => {
				const index = Number(name?.replace("Project ", ""));
				return statusOf(index) === "dormant";
			}),
		).toBe(true);
		await store.close();
	});

	it("re-renders the flowed pages when items change", async () => {
		const { store, workspaces, workspace } = await groupedFixture({
			groupBy: "/status",
			pageSize: 10,
		});
		await addProjects(workspaces, 10);
		expect(
			(await workspaces.renderCollection(workspace.id, "projects")).pages.map(
				(page) => pageSummary(page.html).headers,
			),
		).toEqual([["live:5", "paused:3", "dormant:2"]]);

		await workspaces.addItem({
			workspace: "Portfolio",
			itemId: "project-extra",
			collectionId: "projects",
			bindingId: "project",
			documentName: "Project extra",
			data: { id: "project-extra", title: "Extra", status: "dormant" },
		});
		expect(
			(await workspaces.renderCollection(workspace.id, "projects")).pages.map(
				(page) => pageSummary(page.html).headers,
			),
		).toEqual([["live:5", "paused:3", "dormant:3"], ["dormant+:3"]]);
		await store.close();
	});

	it("keeps one page without groupBy", async () => {
		const { store, workspaces, workspace } = await groupedFixture({});
		await addProjects(workspaces, 30);
		const rendered = await workspaces.renderCollection(
			workspace.id,
			"projects",
		);
		expect(rendered.pages).toHaveLength(1);
		expect(pageSummary(rendered.pages[0]?.html)).toMatchObject({
			headers: [],
		});
		expect(pageSummary(rendered.pages[0]?.html).cards).toHaveLength(30);
		await store.close();
	});

	it.each([undefined, "/status"])(
		"keeps all AUTO cards on one continuous page with groupBy=%s",
		async (groupBy) => {
			const pages = vi.fn(async () => [{ "0": [0, 1] as [number, number] }]);
			const { store, workspaces, workspace } = await groupedFixture(
				groupBy ? { groupBy, pageSize: 2 } : {},
				{ auto: true, pageFlow: { pages } },
			);
			await addProjects(workspaces, 13);
			const rendered = await workspaces.renderCollection(
				workspace.id,
				"projects",
			);
			expect(rendered.canvas).toMatchObject({ format: "AUTO", w: 80, h: 1 });
			expect(rendered.pages).toHaveLength(1);
			expect(pageSummary(rendered.pages[0]?.html).cards).toHaveLength(13);
			expect(pageSummary(rendered.pages[0]?.html).headers).toEqual(
				groupBy ? ["live:6", "paused:5", "dormant:2"] : [],
			);
			expect(pages).not.toHaveBeenCalled();
			await store.close();
		},
	);

	it("still applies physical page flow to fixed-height collection pages", async () => {
		const pages = vi.fn(async () => [
			{ "0": [0, 1] as [number, number] },
			{ "0": [1, null] as [number, null] },
		]);
		const { store, workspaces, workspace } = await groupedFixture(
			{},
			{ pageFlow: { pages } },
		);
		await addProjects(workspaces, 3);
		const rendered = await workspaces.renderCollection(
			workspace.id,
			"projects",
		);
		expect(pages).toHaveBeenCalledTimes(1);
		expect(
			rendered.pages.map((page) => pageSummary(page.html).cards.length),
		).toEqual([1, 2]);
		await store.close();
	});

	async function addPlacedProjects(
		workspaces: ReturnType<typeof createStructuredWorkspaces>,
		projects: Array<[string, string, number | undefined]>,
	) {
		for (const [name, status, place] of projects) {
			await workspaces.addItem({
				workspace: "Portfolio",
				itemId: name,
				collectionId: "projects",
				bindingId: "project",
				documentName: name,
				data: {
					id: name,
					title: name,
					status,
					...(place === undefined ? {} : { place }),
				},
			});
		}
	}

	async function renderedCards(
		workspaces: ReturnType<typeof createStructuredWorkspaces>,
		workspaceId: string,
	) {
		return (
			await workspaces.renderCollection(workspaceId, "projects")
		).pages.map((page) => pageSummary(page.html));
	}

	it("sorts the cards of each group by sortBy, re-evaluated on item and definition changes", async () => {
		const { store, workspaces, workspace } = await groupedFixture({
			groupBy: "/status",
			groupOrder: ["live", "paused"],
			sortBy: "/place",
		});
		await addPlacedProjects(workspaces, [
			["P-a", "paused", 2],
			["L-a", "live", 3],
			["L-b", "live", undefined],
			["L-c", "live", 1],
			["P-b", "paused", 1],
			["L-d", "live", 2],
		]);
		expect(await renderedCards(workspaces, workspace.id)).toMatchObject([
			{
				headers: ["live:4", "paused:2"],
				cards: ["L-c", "L-d", "L-a", "L-b", "P-b", "P-a"],
			},
		]);

		const item = await workspaces.getItem(workspace.id, "L-a");
		if (!item) throw new Error("Item L-a missing.");
		await workspaces.updateItem("Portfolio", "L-a", item.dataRevision, {
			id: "L-a",
			title: "L-a",
			status: "live",
			place: 0,
		});
		expect((await renderedCards(workspaces, workspace.id))[0]?.cards).toEqual([
			"L-a",
			"L-c",
			"L-d",
			"L-b",
			"P-b",
			"P-a",
		]);

		const current = await workspaces.get(workspace.id);
		if (!current) throw new Error("Workspace missing.");
		const representationSchema = structuredClone(current.representationSchema);
		const collection = representationSchema.collections.projects;
		if (!collection) throw new Error("Collection missing.");
		collection.sortDirection = "descending";
		const updated = await workspaces.updateDefinition({
			workspace: workspace.id,
			expectedRevision: current.revision,
			representationSchema,
		});
		expect(updated.representationSchema.collections.projects).toMatchObject({
			sortBy: "/place",
			sortDirection: "descending",
		});
		expect((await renderedCards(workspaces, workspace.id))[0]?.cards).toEqual([
			"L-d",
			"L-c",
			"L-a",
			"L-b",
			"P-a",
			"P-b",
		]);
		await store.close();
	});

	it("sorts the whole slot by sortBy without groupBy and keeps insertion order without sortBy", async () => {
		const sorted = await groupedFixture({ sortBy: "/place" });
		await addPlacedProjects(sorted.workspaces, [
			["A", "live", 3],
			["B", "paused", 1],
			["C", "dormant", 2],
		]);
		expect(
			(await renderedCards(sorted.workspaces, sorted.workspace.id))[0]?.cards,
		).toEqual(["B", "C", "A"]);
		await sorted.store.close();

		const unsorted = await groupedFixture({ groupBy: "/status" });
		await addPlacedProjects(unsorted.workspaces, [
			["A", "live", 3],
			["B", "live", 1],
			["C", "live", 2],
		]);
		expect(
			(await renderedCards(unsorted.workspaces, unsorted.workspace.id))[0]
				?.cards,
		).toEqual(["A", "B", "C"]);
		await unsorted.store.close();
	});

	it("reports an invalid sort as an incomplete definition", async () => {
		const { store, workspaces } = await groupedFixture({
			sortBy: "place",
			sortDirection: "upward" as "ascending",
		});
		expect((await workspaces.get("Portfolio"))?.integrity).toMatchObject({
			status: "incomplete",
			issues: expect.arrayContaining([
				expect.stringContaining("sortBy must be a JSON Pointer"),
				expect.stringContaining('sortDirection must be "ascending"'),
			]),
		});
		await store.close();
	});

	it("reports invalid grouping as an incomplete definition", async () => {
		const { store, workspaces } = await groupedFixture({
			groupBy: "status",
			pageSize: 0,
		});
		expect((await workspaces.get("Portfolio"))?.integrity).toMatchObject({
			status: "incomplete",
			issues: expect.arrayContaining([
				expect.stringContaining("groupBy must be a JSON Pointer"),
				expect.stringContaining("pageSize must be an integer"),
			]),
		});
		await store.close();
	});
});

describe("StructuredWorkspaces compact template styles", () => {
	it("keeps the compact template style sheet once per page, scoped to its cards", async () => {
		const store = createSQLiteStore(":memory:");
		const bus = createBus();
		const documents = createDocuments({ store });
		const canvas = {
			format: "A4" as const,
			orientation: "portrait" as const,
			w: 210,
			h: 297,
			bg: "#fff",
		};
		const detail = createDocument({
			name: "Topic detail",
			canvas,
			pages: [
				{ name: "Detail", elements: [], html: "<h1>{{ state.title }}</h1>" },
			],
		});
		const card = createDocument({
			name: "Topic card",
			canvas,
			pages: [
				{
					name: "Card",
					elements: [],
					html: '<style>body { font-size: 3mm } .card-title { font-weight: 600 } @media print { .card { color: black } }</style><div class="card" data-id="card" data-maket-compact-root><span class="card-title" data-id="title">{{ state.title }}</span><style>.card + .card { border-top: 0 }</style></div>',
				},
			],
		});
		const index = createDocument({
			name: "Topic index",
			canvas,
			pages: [
				{
					name: "Index",
					elements: [],
					html: '<main data-id="page"><span class="card-title" data-id="outside">Index</span><section data-id="grid" data-maket-structured-items="topic"></section></main>',
				},
			],
		});
		for (const document of [detail, card, index]) {
			await documents.create(document);
		}
		const workspaces = structuredWorkspacesWithSources({
			store,
			documents,
			documentStates: createDocumentStates({ store, documents, bus }),
			bus,
		});
		const workspace = await workspaces.create({
			name: "Topics",
			dataSchema: {
				type: "object",
				properties: { id: { type: "string" }, title: { type: "string" } },
				required: ["id", "title"],
			},
			representationSchema: {
				version: 1,
				collections: {
					topics: {
						identity: "/id",
						name: "Topics",
						collectionTemplateDocumentId: index.name,
						bindings: {
							topic: {
								schemaPath: "",
								compactTemplateDocumentId: card.name,
								detailTemplateDocumentId: detail.name,
							},
						},
					},
				},
			},
		});
		for (const title of ["Maket", "Topic graph", "Corpus"]) {
			await workspaces.addItem({
				workspace: "Topics",
				collectionId: "topics",
				bindingId: "topic",
				documentName: `Topic ${title}`,
				data: { id: title, title },
			});
		}

		const html =
			(await workspaces.renderCollection(workspace.id, "topics")).pages[0]
				?.html ?? "";
		const { document } = parseHTML(`<html><body>${html}</body></html>`);
		const styles = [...document.querySelectorAll("style")];
		const cards = [
			...document.querySelectorAll("[data-maket-structured-items] > article"),
		];
		const key = cards[0]?.getAttribute("data-maket-compact-template");

		expect(styles).toHaveLength(1);
		expect(key).toBe(`${(await documents.resolveOrLoad(card.name))?.id}-0`);
		expect(styles[0]?.getAttribute("data-maket-compact-style")).toBe(key);
		expect(
			cards.every(
				(element) =>
					element.getAttribute("data-maket-compact-template") === key &&
					element.querySelector("style") === null,
			),
		).toBe(true);
		const scope = `[data-maket-compact-template="${key}"]`;
		const css = styles[0]?.textContent ?? "";
		expect(css).toContain(`${scope} { font-size: 3mm }`);
		expect(css).toContain(`${scope} .card-title { font-weight: 600 }`);
		expect(css).toContain(`@media print { ${scope} .card { color: black } }`);
		expect(css).toContain(`${scope} .card + .card { border-top: 0 }`);
		expect(css.replaceAll(`${scope} .card-title`, "")).not.toContain(
			".card-title",
		);
		expect(cards).toHaveLength(3);
		await store.close();
	});
});

describe("StructuredWorkspaces definition control and check", () => {
	const bookSchema = {
		type: "object",
		properties: {
			title: { type: "string" },
			status: { type: "string", enum: ["open", "done"] },
			id: { type: "string" },
		},
		required: ["title", "status", "id"],
		additionalProperties: false,
	};

	function bare() {
		const store = createSQLiteStore(":memory:");
		const bus = createBus();
		const documents = createDocuments({ store });
		const documentStates = createDocumentStates({ store, documents, bus });
		const workspaces = structuredWorkspacesWithSources({
			store,
			documents,
			documentStates,
			bus,
		});
		return { store, bus, documents, documentStates, workspaces };
	}

	it("creates a ready Workspace from a data schema alone, its templates in the Workspace category", async () => {
		const { store, workspaces } = bare();
		const workspace = await workspaces.create({
			name: "Books",
			dataSchema: bookSchema,
			representationSchema: {
				collections: { items: { name: "Items", identity: "/id" } },
			},
		});
		const view = await workspaces.get(workspace.id);
		expect(view?.integrity.status).toBe("ready");
		expect(view?.representationSchema.collections.items).toMatchObject({
			name: "Items",
			bindings: { item: { schemaPath: "" } },
		});
		expect(
			view?.templateDocuments.map((document) => document.documentName),
		).toEqual([
			"Books — Items — index template",
			"Books — Items — detail template",
			"Books — Items — card template",
		]);
		for (const name of await store.listDocumentNames())
			expect((await store.loadOne(name))?.category).toBe(
				"Structured Workspaces/Books",
			);
		expect(await workspaces.check(workspace.id)).toMatchObject({
			verdict: "ready",
			findings: [expect.objectContaining({ severity: "hint", object: "item" })],
		});
		await store.close();
	});

	it("refuses an incomplete create with one finding per error and persists nothing", async () => {
		const { store, workspaces } = bare();
		let refusal: unknown;
		try {
			await workspaces.create({
				name: "Books",
				dataSchema: bookSchema,
				representationSchema: {
					collections: {
						shelf: {
							identity: "/id",
							name: "Shelf",
							groupBy: "/genre",
							bindings: { book: { detailTemplateDocumentId: "Book page" } },
						},
					},
				},
			});
		} catch (error) {
			refusal = error;
		}
		expect(isStructuredWorkspaceRefusal(refusal)).toBe(true);
		if (!isStructuredWorkspaceRefusal(refusal)) throw new Error("No refusal.");
		expect(refusal.message).toBe(
			'Structured Workspace "Books" was not created: its definition has 2 error(s).',
		);
		expect(refusal.findings).toEqual([
			expect.objectContaining({
				severity: "error",
				object: "template",
				collection: "shelf",
				path: "representation_schema.collections.shelf.bindings.book.detailTemplateDocumentId",
				message: 'No document is named or identified "Book page".',
				fix: expect.stringContaining("Remove detailTemplateDocumentId"),
				next: expect.stringContaining("action=create workspace=Books"),
			}),
			expect.objectContaining({
				object: "index",
				path: "representation_schema.collections.shelf.groupBy",
			}),
		]);
		expect(await workspaces.list()).toEqual([]);
		expect(await store.listDocumentNames()).toEqual([]);
		await store.close();
	});

	it("persists an incomplete definition only with allowIncomplete", async () => {
		const { store, workspaces } = bare();
		const workspace = await workspaces.create({
			name: "Books",
			dataSchema: bookSchema,
			representationSchema: {
				collections: { shelf: { identity: "/id", groupBy: "/genre" } },
			},
			allowIncomplete: true,
		});
		expect(await workspaces.check(workspace.id)).toMatchObject({
			verdict: "not ready",
			findings: expect.arrayContaining([
				expect.objectContaining({ severity: "error", object: "index" }),
			]),
		});
		await store.close();
	});

	it("keeps the previous definition when an update has errors", async () => {
		const { store, workspaces } = bare();
		const workspace = await workspaces.create({
			name: "Books",
			dataSchema: bookSchema,
			representationSchema: {
				collections: { items: { name: "Items", identity: "/id" } },
			},
		});
		const before = await workspaces.get(workspace.id);
		await expect(
			workspaces.updateDefinition({
				workspace: workspace.id,
				expectedRevision: 1,
				representationSchema: {
					collections: {
						items: { detailTemplateHtml: "<h1>{{ state.titel }}</h1>" },
					},
				},
			}),
		).rejects.toThrow("keeps its definition at revision 1");
		const after = await workspaces.get(workspace.id);
		expect(after?.revision).toBe(1);
		expect(after?.representationSchema).toEqual(before?.representationSchema);
		expect(after?.templateDocuments).toEqual(before?.templateDocuments);
		await store.close();
	});

	it("regenerates templates whose references no longer resolve, so check's fix reaches ready", async () => {
		const { store, documents, workspaces } = bare();
		const workspace = await workspaces.create({
			name: "Books",
			dataSchema: bookSchema,
			representationSchema: {
				collections: { items: { name: "Items", identity: "/id" } },
			},
		});
		for (const name of [
			"Books — Items — index template",
			"Books — Items — card template",
		])
			expect(
				await documents.delete(name, { allowStructuredWorkspace: true }),
			).toBe(true);
		const broken = await workspaces.check(workspace.id);
		expect(broken.verdict).toBe("not ready");
		expect(broken.findings).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					path: "representation_schema.collections.items.collectionTemplateDocumentId",
					fix: expect.stringContaining("Remove collectionTemplateDocumentId"),
				}),
			]),
		);
		const current = await workspaces.get(workspace.id);
		await workspaces.updateDefinition({
			workspace: workspace.id,
			expectedRevision: current?.revision ?? 0,
			representationSchema: { collections: { items: { name: "Items" } } },
		});
		expect((await workspaces.check(workspace.id)).verdict).toBe("ready");
		expect(
			(await workspaces.get(workspace.id))?.templateDocuments.map(
				(document) => document.documentName,
			),
		).toEqual([
			"Books — Items — index template",
			"Books — Items — detail template",
			"Books — Items — card template",
		]);
		await store.close();
	});

	it("deletes the generated templates a new definition replaces, without numbered leftovers", async () => {
		const { store, documents, workspaces } = bare();
		const workspace = await workspaces.create({
			name: "Books",
			dataSchema: bookSchema,
			representationSchema: {
				collections: { items: { name: "Items", identity: "/id" } },
			},
		});
		const oldDetail = await documents.resolveOrLoad(
			"Books — Items — detail template",
		);
		await workspaces.updateDefinition({
			workspace: workspace.id,
			expectedRevision: 1,
			representationSchema: {
				collections: {
					items: {
						detailTemplateHtml:
							'<article data-id="book"><h1 data-id="title">{{ state.title }}</h1></article>',
					},
				},
			},
		});
		const detail = await documents.resolveOrLoad(
			"Books — Items — detail template",
		);
		expect(detail?.id).not.toBe(oldDetail?.id);
		expect(detail?.pages[0]?.html).toContain('data-id="book"');
		expect(await documents.resolveById(oldDetail?.id ?? "")).toBeNull();
		expect(
			(await store.listDocumentNames()).filter((name) => / \d+$/.test(name)),
		).toEqual([]);
		expect(
			(await workspaces.get(workspace.id))?.templateDocuments.map(
				(document) => document.documentName,
			),
		).toEqual([
			"Books — Items — index template",
			"Books — Items — detail template",
			"Books — Items — card template",
		]);
		await store.close();
	});

	const legacyIndexHtml = (title: string) =>
		`<style>.maket-index{box-sizing:border-box;padding:12mm;font-family:var(--charte-font-body,system-ui,sans-serif)}.maket-index h1{margin:0 0 6mm;font-size:8mm}.maket-index__items{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:4mm}</style><main data-id="index" class="maket-index"><h1 data-id="index-title">${title}</h1><section data-id="index-items" class="maket-index__items" data-maket-structured-items></section></main>`;
	const a4 = {
		format: "A4",
		orientation: "portrait",
		w: 210,
		h: 297,
		bg: "#ffffff",
	};

	/** A Workspace as Maket stored it before the narrow index: its generated
	 * index template and collection document on an A4 page. */
	async function legacyWorkspace(
		documents: ReturnType<typeof createDocuments>,
	) {
		const template = await documents.resolveOrLoad(
			"Books — Items — index template",
		);
		const collection = await documents.resolveOrLoad("Books — Items");
		if (!template?.pages[0] || !collection) throw new Error("No index.");
		template.canvas = { ...a4 };
		template.pages[0].html = legacyIndexHtml("Mes pièces");
		await documents.change(template.name, () => undefined);
		collection.canvas = { ...a4 };
		await documents.change(collection.name, () => undefined);
		return { template, collection };
	}

	it("generates the index from the schema alone as a narrow content-height page and keeps the other templates A4", async () => {
		const { store, documents, workspaces } = bare();
		const workspace = await workspaces.create({
			name: "Books",
			dataSchema: bookSchema,
			representationSchema: {
				collections: { items: { name: "Items", identity: "/id" } },
			},
		});
		await workspaces.get(workspace.id);
		for (const name of ["Books — Items — index template", "Books — Items"])
			expect((await documents.resolveOrLoad(name))?.canvas).toMatchObject({
				format: "AUTO",
				w: 96,
				h: 1,
			});
		for (const name of [
			"Books — Items — detail template",
			"Books — Items — card template",
		])
			expect((await documents.resolveOrLoad(name))?.canvas).toMatchObject({
				format: "A4",
				w: 210,
				h: 297,
			});
		await store.close();
	});

	it("keeps an inline index HTML on its A4 page", async () => {
		const { store, documents, workspaces } = bare();
		await workspaces.create({
			name: "Books",
			dataSchema: bookSchema,
			representationSchema: {
				collections: {
					items: {
						identity: "/id",
						name: "Items",
						indexTemplateHtml:
							'<main data-id="shelf"><section data-maket-structured-items></section></main>',
					},
				},
			},
		});
		expect(
			(await documents.resolveOrLoad("Books — Items — index template"))?.canvas,
		).toMatchObject({ format: "A4", w: 210 });
		await store.close();
	});

	it("gives a generated A4 index the narrow page through check's fix, sync_template", async () => {
		const { store, documents, workspaces } = bare();
		const workspace = await workspaces.create({
			name: "Books",
			dataSchema: bookSchema,
			representationSchema: {
				collections: { items: { name: "Items", identity: "/id" } },
			},
		});
		await workspaces.get(workspace.id);
		const { template, collection } = await legacyWorkspace(documents);
		const finding = (await workspaces.check(workspace.id)).findings.find(
			(candidate) =>
				candidate.object === "index" &&
				candidate.severity === "warning" &&
				candidate.next?.includes("action=sync_template"),
		);
		expect(finding).toMatchObject({
			collection: "items",
			path: 'document "Books — Items — index template"',
			next: `maket_structured_workspace action=sync_template workspace=${workspace.id} collection=items`,
		});
		await workspaces.syncTemplates(workspace.id, "items");
		expect(template.canvas).toMatchObject({ format: "AUTO", w: 96, h: 1 });
		expect(template.pages[0]?.html).toContain(
			"grid-template-columns:minmax(0,1fr)",
		);
		expect(template.pages[0]?.html).toContain(
			'<h1 data-id="index-title">Mes pièces</h1>',
		);
		expect(collection.canvas).toMatchObject({ format: "AUTO", w: 96, h: 1 });
		expect(collection.pages[0]?.html).toBe(template.pages[0]?.html);
		expect(
			(await workspaces.check(workspace.id)).findings.some((candidate) =>
				candidate.message.includes("unreadable in the list pane"),
			),
		).toBe(false);
		await store.close();
	});

	it("gives a generated A4 index the narrow page at the next update_definition", async () => {
		const { store, documents, workspaces } = bare();
		const workspace = await workspaces.create({
			name: "Books",
			dataSchema: bookSchema,
			representationSchema: {
				collections: { items: { name: "Items", identity: "/id" } },
			},
		});
		await workspaces.get(workspace.id);
		const { template, collection } = await legacyWorkspace(documents);
		await workspaces.updateDefinition({
			workspace: workspace.id,
			expectedRevision: 1,
			representationSchema: { collections: { items: { name: "Items" } } },
		});
		expect(
			(await documents.resolveOrLoad("Books — Items — index template"))?.id,
		).toBe(template.id);
		expect(template.canvas).toMatchObject({ format: "AUTO", w: 96 });
		expect(collection.canvas).toMatchObject({ format: "AUTO", w: 96 });
		await store.close();
	});

	it("leaves an index the agent wrote inline or edited on its page", async () => {
		const { store, documents, workspaces } = bare();
		const workspace = await workspaces.create({
			name: "Books",
			dataSchema: bookSchema,
			representationSchema: {
				collections: { items: { name: "Items", identity: "/id" } },
			},
		});
		await workspaces.get(workspace.id);
		const { template, collection } = await legacyWorkspace(documents);
		const edited = legacyIndexHtml("Mes pièces").replace("gap:4mm", "gap:6mm");
		if (template.pages[0]) template.pages[0].html = edited;
		await documents.change(template.name, () => undefined);
		expect(
			(await workspaces.check(workspace.id)).findings.some((candidate) =>
				candidate.message.includes("unreadable in the list pane"),
			),
		).toBe(false);
		await workspaces.syncTemplates(workspace.id, "items");
		expect(template.canvas).toMatchObject({ format: "A4", w: 210 });
		expect(template.pages[0]?.html).toBe(edited);
		expect(collection.canvas).toMatchObject({ format: "A4", w: 210 });
		await store.close();
	});

	const fullPageWarning = async (
		workspaces: Awaited<ReturnType<typeof bare>>["workspaces"],
		id: string,
	) =>
		(await workspaces.check(id)).findings.filter((candidate) =>
			candidate.message.includes("unreadable in the list pane"),
		);

	it("leaves a narrow generated index whose title or canvas alone the agent changed", async () => {
		for (const change of ["title", "canvas"] as const) {
			const { store, documents, workspaces } = bare();
			const workspace = await workspaces.create({
				name: "Books",
				dataSchema: bookSchema,
				representationSchema: {
					collections: { items: { name: "Items", identity: "/id" } },
				},
			});
			await workspaces.get(workspace.id);
			const template = await documents.resolveOrLoad(
				"Books — Items — index template",
			);
			const page = template?.pages[0];
			if (!template || !page?.html) throw new Error("No index.");
			if (change === "title")
				page.html = page.html.replace(">Items</h1>", ">Mes livres</h1>");
			else template.canvas = { ...template.canvas, w: 120 };
			await documents.change(template.name, () => undefined);
			const html = page.html;
			const canvas = structuredClone(template.canvas);
			expect(await fullPageWarning(workspaces, workspace.id)).toEqual([]);
			await workspaces.syncTemplates(workspace.id, "items");
			await workspaces.updateDefinition({
				workspace: workspace.id,
				expectedRevision: 1,
				representationSchema: { collections: { items: { name: "Items" } } },
			});
			expect(page.html).toBe(html);
			expect(template.canvas).toEqual(canvas);
			await store.close();
		}
	});

	it("never treats an inline index HTML as generated, even equal to the former generated markup", async () => {
		const { store, documents, workspaces } = bare();
		const workspace = await workspaces.create({
			name: "Books",
			dataSchema: bookSchema,
			representationSchema: {
				collections: {
					items: {
						identity: "/id",
						name: "Items",
						indexTemplateHtml: legacyIndexHtml("Items"),
					},
				},
			},
		});
		await workspaces.get(workspace.id);
		const template = await documents.resolveOrLoad(
			"Books — Items — index template",
		);
		expect(template?.meta.structuredWorkspaceGenerated).toBeUndefined();
		expect(await fullPageWarning(workspaces, workspace.id)).toEqual([]);
		await workspaces.syncTemplates(workspace.id, "items");
		expect(template?.canvas).toMatchObject({ format: "A4", w: 210 });
		expect(template?.pages[0]?.html).toBe(legacyIndexHtml("Items"));
		await workspaces.updateDefinition({
			workspace: workspace.id,
			expectedRevision: 1,
			representationSchema: { collections: { items: { name: "Items" } } },
		});
		expect(await documents.resolveById(template?.id ?? "")).not.toBeNull();
		await workspaces.updateDefinition({
			workspace: workspace.id,
			expectedRevision: 2,
			representationSchema: {
				collections: {
					items: {
						name: "Items",
						indexTemplateHtml:
							'<main data-id="shelf"><section data-maket-structured-items></section></main>',
					},
				},
			},
		});
		expect(await documents.resolveById(template?.id ?? "")).toBeNull();
		expect(
			(await store.listDocumentNames()).filter((name) => / \d+$/.test(name)),
		).toEqual([]);
		await store.close();
	});

	it("tells to unlock a locked generated A4 index, and the warning clears once synchronized", async () => {
		const { store, documents, workspaces } = bare();
		const workspace = await workspaces.create({
			name: "Books",
			dataSchema: bookSchema,
			representationSchema: {
				collections: { items: { name: "Items", identity: "/id" } },
			},
		});
		await workspaces.get(workspace.id);
		const { template } = await legacyWorkspace(documents);
		template.meta.locked = true;
		await documents.change(template.name, () => undefined);
		const [locked] = await fullPageWarning(workspaces, workspace.id);
		expect(locked?.next).toBe(
			`maket_workspace action=lock doc="Books — Items — index template" locked=false, then maket_structured_workspace action=sync_template workspace=${workspace.id} collection=items`,
		);
		await workspaces.syncTemplates(workspace.id, "items");
		expect(template.canvas).toMatchObject({ format: "A4" });
		template.meta.locked = false;
		await documents.change(template.name, () => undefined);
		expect((await fullPageWarning(workspaces, workspace.id))[0]?.next).toBe(
			`maket_structured_workspace action=sync_template workspace=${workspace.id} collection=items`,
		);
		await workspaces.syncTemplates(workspace.id, "items");
		expect(template.canvas).toMatchObject({ format: "AUTO", w: 96 });
		expect(await fullPageWarning(workspaces, workspace.id)).toEqual([]);
		await store.close();
	});

	it("shows Unicode property names and reports every property the generated templates leave out", async () => {
		const { store, documents, workspaces } = bare();
		const workspace = await workspaces.create({
			name: "Livres",
			dataSchema: {
				required: ["id"],
				type: "object",
				properties: {
					id: { type: "string" },
					titre: { type: "string" },
					année: { type: "integer" },
					adresse: {
						type: "object",
						properties: { ville: { type: "string" } },
					},
					personnes: {
						type: "array",
						items: { type: "object", properties: { nom: { type: "string" } } },
					},
					"a b": { type: "string" },
				},
			},
			representationSchema: {
				collections: { items: { name: "Items", identity: "/id" } },
			},
		});
		expect(
			(await documents.resolveOrLoad("Livres — Items — detail template"))
				?.pages[0]?.html,
		).toContain("<dt>Année</dt><dd>{{ state.année }}</dd>");
		const check = await workspaces.check(workspace.id);
		expect(check.verdict).toBe("ready");
		expect(
			check.findings
				.filter((finding) => finding.object === "template")
				.map((finding) => finding.message),
		).toEqual([
			'Property "adresse" is not shown by the generated templates: it is a nested object.',
			'Property "personnes" is not shown by the generated templates: it is a list of objects or lists.',
			'Property "a b" is not shown by the generated templates: its name cannot be used in a placeholder.',
		]);
		await store.close();
	});

	it("points a oneOf binding at a concrete branch", async () => {
		const { store, documents, workspaces } = bare();
		const generated = await workspaces.create({
			name: "Delivery",
			dataSchema,
			representationSchema: {
				collections: { items: { name: "Items", identity: "/id" } },
			},
			allowIncomplete: true,
		});
		expect((await workspaces.check(generated.id)).findings).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					severity: "hint",
					message:
						"The generated templates show no property: the binding schema has no direct properties (it uses oneOf).",
					fix: expect.stringContaining(
						'Set the binding schemaPath to a concrete branch such as "/$defs/task"',
					),
				}),
			]),
		);
		let refusal: unknown;
		try {
			await workspaces.create({
				name: "Inline delivery",
				dataSchema,
				representationSchema: {
					collections: {
						items: {
							identity: "/id",
							detailTemplateHtml: "<h1>{{ state.title }}</h1>",
						},
					},
				},
			});
		} catch (error) {
			refusal = error;
		}
		if (!isStructuredWorkspaceRefusal(refusal)) throw new Error("No refusal.");
		expect(refusal.findings).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					message: expect.stringContaining(
						'unsupported schema keyword "oneOf"',
					),
					fix: expect.stringContaining(
						'Set the binding schemaPath to a concrete branch such as "/$defs/task"',
					),
				}),
			]),
		);
		const typo = createDocument({
			name: "Book index",
			canvas: {
				format: "A4",
				orientation: "portrait",
				w: 210,
				h: 297,
				bg: "#fff",
			},
		});
		await documents.create(typo);
		await expect(
			workspaces.create({
				name: "Books",
				dataSchema: bookSchema,
				representationSchema: {
					collections: {
						items: {
							identity: "/id",
							collectionTemplateDocumentId: "Bok index",
						},
					},
				},
			}),
		).rejects.toThrow();
		try {
			await workspaces.create({
				name: "Books",
				dataSchema: bookSchema,
				representationSchema: {
					collections: {
						items: {
							identity: "/id",
							collectionTemplateDocumentId: "Bok index",
						},
					},
				},
			});
		} catch (error) {
			if (!isStructuredWorkspaceRefusal(error)) throw error;
			expect(error.findings[0]?.fix).toBe(
				'Remove collectionTemplateDocumentId so Maket creates the template itself, or use the exact name "Book index".',
			);
		}
		await store.close();
	});

	it("suggests an existing branch for a oneOf root without definitions, and following it reaches ready", async () => {
		const { store, documents, workspaces } = bare();
		const alternatives = {
			oneOf: [
				{
					type: "object",
					properties: { title: { type: "string" }, id: { type: "string" } },
					required: ["title", "id"],
				},
				{ type: "object", properties: { name: { type: "string" } } },
			],
		};
		const workspace = await workspaces.create({
			name: "Alternatives",
			dataSchema: alternatives,
			representationSchema: {
				collections: { items: { name: "Items", identity: "/id" } },
			},
			allowIncomplete: true,
		});
		const hint = (await workspaces.check(workspace.id)).findings.find(
			(finding) => finding.object === "template",
		);
		expect(hint?.fix).toBe(
			'Set the binding schemaPath to a concrete branch such as "/oneOf/0", whose properties the template can name.',
		);
		await workspaces.updateDefinition({
			workspace: workspace.id,
			expectedRevision: 1,
			representationSchema: {
				collections: {
					items: { bindings: { item: { schemaPath: "/oneOf/0" } } },
				},
			},
		});
		const check = await workspaces.check(workspace.id);
		expect(check.verdict).toBe("ready");
		expect(
			check.findings.filter((finding) => finding.object === "template"),
		).toEqual([]);
		expect(
			(await documents.resolveOrLoad("Alternatives — Items — detail template"))
				?.pages[0]?.html,
		).toContain("{{ state.title }}");
		expect(
			(await store.listDocumentNames()).filter((name) => / \d+$/.test(name)),
		).toEqual([]);
		const inline = {
			detailTemplateHtml: '<h1 data-id="title">{{ state.title }}</h1>',
		};
		let refusal: unknown;
		try {
			await workspaces.create({
				name: "Inline alternatives",
				dataSchema: alternatives,
				representationSchema: { collections: { items: inline } },
			});
		} catch (error) {
			refusal = error;
		}
		if (!isStructuredWorkspaceRefusal(refusal)) throw new Error("No refusal.");
		expect(
			refusal.findings.some((finding) => finding.fix.includes('"/oneOf/0"')),
		).toBe(true);
		const fixed = await workspaces.create({
			name: "Inline alternatives",
			dataSchema: alternatives,
			representationSchema: {
				collections: {
					items: {
						identity: "/id",
						bindings: { item: { schemaPath: "/oneOf/0", ...inline } },
					},
				},
			},
		});
		expect((await workspaces.check(fixed.id)).verdict).toBe("ready");
		await store.close();
	});

	it("returns released named templates to the category they had, or to Templates", async () => {
		const { store, documents, workspaces } = bare();
		const canvas = {
			format: "A4",
			orientation: "portrait",
			w: 210,
			h: 297,
			bg: "#fff",
		};
		const named = [
			createDocument({
				name: "Shelf index",
				category: "Library shelf",
				canvas,
				pages: [
					{
						name: "Index",
						elements: [],
						html: '<main data-id="index"><section data-id="cards" data-maket-structured-items></section></main>',
					},
				],
			}),
			createDocument({
				name: "Shelf detail",
				canvas,
				pages: [
					{
						name: "Detail",
						elements: [],
						html: '<h1 data-id="title">{{ state.title }}</h1>',
					},
				],
			}),
		];
		for (const document of named) {
			await documents.create(document);
		}
		const workspace = await workspaces.create({
			name: "Books",
			dataSchema: bookSchema,
			representationSchema: {
				collections: {
					items: {
						identity: "/id",
						name: "Items",
						collectionTemplateDocumentId: "Shelf index",
						bindings: { item: { detailTemplateDocumentId: "Shelf detail" } },
					},
				},
			},
		});
		for (const name of ["Shelf index", "Shelf detail"])
			expect((await documents.resolveOrLoad(name))?.category).toBe(
				"Structured Workspaces/Books",
			);
		const detailOwner = (await documents.resolveOrLoad("Shelf detail"))?.meta
			.structuredWorkspace;
		if (detailOwner?.role !== "template") throw new Error("Owner missing.");
		expect(detailOwner.previousCategory).toBe("general");
		delete detailOwner.previousCategory;
		await workspaces.updateDefinition({
			workspace: workspace.id,
			expectedRevision: 1,
			representationSchema: {
				collections: {
					items: {
						indexTemplateHtml:
							'<main data-id="index"><section data-id="cards" data-maket-structured-items></section></main>',
						detailTemplateHtml: '<h1 data-id="title">{{ state.title }}</h1>',
					},
				},
			},
		});
		expect(await documents.resolveOrLoad("Shelf index")).toMatchObject({
			category: "Library shelf",
			meta: {},
		});
		expect(
			(await documents.resolveOrLoad("Shelf index"))?.meta.structuredWorkspace,
		).toBeUndefined();
		expect((await documents.resolveOrLoad("Shelf detail"))?.category).toBe(
			"Templates",
		);
		expect(
			(await documents.resolveOrLoad("Shelf detail"))?.meta.structuredWorkspace,
		).toBeUndefined();
		expect((await workspaces.check(workspace.id)).verdict).toBe("ready");
		await store.close();
	});

	it("checks item data, item documents and template synchronization", async () => {
		const { store, documents, workspaces } = bare();
		const workspace = await workspaces.create({
			name: "Books",
			dataSchema: bookSchema,
			representationSchema: {
				collections: { items: { name: "Items", identity: "/id" } },
			},
		});
		const first = await workspaces.addItem({
			workspace: workspace.id,
			collectionId: "items",
			bindingId: "item",
			documentName: "Dune",
			data: { id: "dune", title: "Dune", status: "open" },
		});
		const second = await workspaces.addItem({
			workspace: workspace.id,
			collectionId: "items",
			bindingId: "item",
			documentName: "Emma",
			data: { id: "emma", title: "Emma", status: "done" },
		});
		expect(await workspaces.check(workspace.id)).toEqual({
			workspace: "Books",
			verdict: "ready",
			findings: [],
		});
		for (const item of [first, second])
			expect(
				(await workspaces.openItem(workspace.id, item.documentName))?.id,
			).toBe(item.documentId);
		expect(await workspaces.check(workspace.id)).toEqual({
			workspace: "Books",
			verdict: "ready",
			findings: [],
		});
		const stricter = {
			...bookSchema,
			properties: {
				...bookSchema.properties,
				status: { type: "string", enum: ["open"] },
			},
		};
		const current = await store.loadStructuredWorkspace(workspace.id);
		if (!current) throw new Error("Workspace missing.");
		await store.updateStructuredWorkspace(
			workspace.id,
			current.revision,
			stricter,
			current.representationSchema,
		);
		const detail = await documents.resolveOrLoad(
			"Books — Items — detail template",
		);
		if (!detail?.pages[0]) throw new Error("Detail missing.");
		detail.pages[0].html = `${detail.pages[0].html}<p data-id="note">Note</p>`;
		const loadBatch = store.loadStructuredWorkspaceItemBatch.bind(store);
		vi.spyOn(store, "loadStructuredWorkspaceItemBatch").mockImplementation(
			async (query) => {
				const result = await loadBatch(query);
				return {
					...result,
					rows: result.rows.map((row) =>
						row.id === first.id ? { ...row, data: null } : row,
					),
				};
			},
		);
		const check = await workspaces.check(workspace.id);
		expect(check.verdict).toBe("not ready");
		expect(check.findings).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					severity: "error",
					object: "item",
					path: `item "${first.id}"`,
					message: `Item "${first.id}" has no data in its source.`,
					fix: "Write the item data with update_item; it keeps the item id and position.",
					next: expect.stringContaining(
						`action=update_item workspace=${workspace.id} item=${first.id}`,
					),
				}),
				expect.objectContaining({
					severity: "error",
					object: "item",
					path: `item "${second.id}" /status`,
					fix: 'Use one of ["open"] at /status.',
					next: expect.stringContaining(
						`action=update_item workspace=${workspace.id} item=${second.id} expected_revision=1`,
					),
				}),
				expect.objectContaining({
					severity: "warning",
					object: "template",
					next: `maket_structured_workspace action=sync_template workspace=${workspace.id} collection=items`,
				}),
			]),
		);
		await store.close();
	});
});

/** A second engine over the Store of `store`, holding no document in
 * memory, as after a restart. */
function restarted(
	store: ReturnType<typeof createSQLiteStore>,
	cacheSize = 64,
) {
	const bus = createBus();
	const documents = createDocuments({
		store,
		config: { DOCUMENT_CACHE_SIZE: cacheSize },
	});
	const documentStates = createDocumentStates({ store, documents, bus });
	const workspaces = structuredWorkspacesWithSources({
		store,
		documents,
		documentStates,
		bus,
	});
	return { bus, documents, documentStates, workspaces };
}

describe("StructuredWorkspaces searches read the Store", () => {
	it("removes at the end of an export the item documents created for it, absent from memory, and keeps the one a user changed meanwhile", async () => {
		const { store, workspaces } = await fixture();
		await addTask(workspaces);
		await workspaces.addItem({
			workspace: "Delivery",
			itemId: "task-2",
			collectionId: "backlog",
			bindingId: "task",
			documentName: "Write the notes",
			data: { id: "task-2", kind: "task", title: "Notes", done: false },
		});
		const fresh = restarted(store, 1);
		const materialized =
			await fresh.workspaces.materializeItemDocuments(undefined);
		expect([...materialized.held].sort()).toEqual([
			"Ship the release",
			"Write the notes",
		]);
		await fresh.documents.change("Write the notes", (document) => {
			document.meta.teamNotes = "changed during the export";
		});
		await fresh.bus.emit("document:saved", { docName: "Write the notes" });
		await store.saveDoc(
			createDocument({
				name: "Elsewhere",
				canvas: {
					format: "A4",
					orientation: "portrait",
					w: 210,
					h: 297,
					bg: "#fff",
				},
			}),
		);
		await fresh.documents.resolveOrLoad("Elsewhere");
		await fresh.workspaces.releaseItemDocuments(materialized.held);
		expect(await store.loadOne("Ship the release")).toBeNull();
		expect((await store.loadOne("Write the notes"))?.meta.teamNotes).toBe(
			"changed during the export",
		);
	});

	it("refuses to sync templates when an item document no one opened since the start is locked", async () => {
		const { store, documents, workspaces, workspace } = await fixture();
		const item = await addTask(workspaces);
		await workspaces.openItem(workspace.id, item.documentName);
		const locked = await documents.change(item.documentName, (document) => {
			document.meta.locked = true;
		});
		expect(locked.ok).toBe(true);
		const fresh = restarted(store);
		await expect(fresh.workspaces.syncTemplates("Delivery")).rejects.toThrow(
			`Document "${item.documentName}" is locked`,
		);
		await store.close();
	});

	it("refuses to rename a workspace whose collection document, not held in memory, is locked", async () => {
		const { store, documents, workspaces, workspace } = await fixture();
		const collection = (await workspaces.get(workspace.id))
			?.collectionDocuments[0];
		if (!collection) throw new Error("Collection document missing.");
		await documents.change(collection.documentName, (document) => {
			document.meta.locked = true;
		});
		const fresh = restarted(store);
		await expect(
			fresh.workspaces.rename(workspace.id, "Operations", workspace.revision),
		).rejects.toThrow(`Document "${collection.documentName}" is locked`);
		await store.close();
	});

	it("finds a referenced template and proposes close names among the stored documents, none held in memory", async () => {
		const store = createSQLiteStore(":memory:");
		const template = createDocument({
			name: "Task template",
			canvas: {
				format: "A4",
				orientation: "portrait",
				w: 210,
				h: 297,
				bg: "#fff",
			},
			pages: [
				{
					name: "Task",
					elements: [],
					html: '<h1 data-id="title">{{ state.title }}</h1>',
				},
			],
		});
		await store.saveDocs([
			template,
			createDocument({
				name: "Collection template",
				canvas: template.canvas,
				pages: [
					{
						name: "Collection",
						elements: [],
						html: '<main data-id="collection"><section data-maket-structured-items="task"></section></main>',
					},
				],
			}),
		]);
		const fresh = restarted(store);
		const created = await fresh.workspaces.create({
			name: "Library",
			dataSchema,
			representationSchema: {
				version: 1,
				collections: {
					shelf: {
						name: "Shelf",
						identity: "/id",
						collectionTemplateDocumentId: "Collection template",
						bindings: {
							task: {
								schemaPath: "/$defs/task",
								detailTemplateDocumentId: template.name,
							},
						},
					},
				},
			},
		});
		expect((await fresh.workspaces.get(created.id))?.integrity.status).toBe(
			"ready",
		);
		const again = restarted(store);
		let refusal: unknown;
		try {
			await again.workspaces.create({
				name: "Typos",
				dataSchema,
				representationSchema: {
					version: 1,
					collections: {
						shelf: {
							name: "Shelf",
							identity: "/id",
							collectionTemplateDocumentId: "Collection template",
							bindings: {
								task: {
									schemaPath: "/$defs/task",
									detailTemplateDocumentId: "Task templat",
								},
							},
						},
					},
				},
			});
		} catch (error) {
			refusal = error;
		}
		expect(JSON.stringify(refusal)).toContain(
			'use the exact name \\"Task template\\"',
		);
		await store.close();
	});

	it("applies a modification that waited behind the rename of its workspace to the collection document under its new name", async () => {
		const { store, documents, workspaces, workspace } = await fixture();
		const collection = (await workspaces.get(workspace.id))
			?.collectionDocuments[0];
		if (!collection) throw new Error("Collection document missing.");
		const rename = store.renameStructuredWorkspace.bind(store);
		let entered: () => void = () => {};
		const inside = new Promise<void>((resolve) => {
			entered = resolve;
		});
		let release: () => void = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		vi.spyOn(store, "renameStructuredWorkspace").mockImplementation(
			async (...args) => {
				entered();
				await held;
				return await rename(...args);
			},
		);
		const renaming = workspaces.rename(
			workspace.id,
			"Operations",
			workspace.revision,
		);
		await inside;
		const changing = documents.change(collection.documentName, (document) => {
			document.meta.teamNotes = "after the rename";
		});
		release();
		const [, changed] = await Promise.all([renaming, changing]);
		expect(changed.ok && changed.document.name).toBe("Operations — Backlog");
		expect((await store.loadOne("Operations — Backlog"))?.meta.teamNotes).toBe(
			"after the rename",
		);
		expect(await store.loadOne(collection.documentName)).toBeNull();
		await store.close();
	});
});

/** Note every read of a whole document that finds one, and make it fail
 * unless `fail` is false; a lookup that finds nothing still answers null. */
function refuseWholeDocuments(
	store: ReturnType<typeof createSQLiteStore>,
	{ fail = true } = {},
) {
	const read: string[] = [];
	for (const method of ["loadOne", "loadById"] as const) {
		const original = store[method].bind(store) as (
			...args: unknown[]
		) => Promise<unknown>;
		vi.spyOn(store, method).mockImplementation((async (...args: unknown[]) => {
			const found = await original(...args);
			if (found && (!Array.isArray(found) || found.length > 0)) {
				read.push(`${method}(${JSON.stringify(args[0] ?? "")})`);
				if (fail) throw new Error(`${method} read a whole document`);
			}
			return found;
		}) as never);
	}
	return read;
}

describe("StructuredWorkspaces searches with every read of a whole document failing", () => {
	it("refuses to rename a workspace whose collection document, not held in memory, is locked, without reading a whole document", async () => {
		const { store, documents, workspaces, workspace } = await fixture();
		const collection = (await workspaces.get(workspace.id))
			?.collectionDocuments[0];
		if (!collection) throw new Error("Collection document missing.");
		await documents.change(collection.documentName, (document) => {
			document.meta.locked = true;
		});
		const fresh = restarted(store);
		const read = refuseWholeDocuments(store, { fail: false });
		try {
			await expect(
				fresh.workspaces.rename(workspace.id, "Operations", workspace.revision),
			).rejects.toThrow(`Document "${collection.documentName}" is locked`);
			expect(read).toEqual([]);
		} finally {
			vi.restoreAllMocks();
			await store.close();
		}
	});

	it("proposes close names among stored documents none held in memory, without reading a whole document", async () => {
		const { store } = await fixture();
		const fresh = restarted(store);
		const read = refuseWholeDocuments(store);
		let refusal: unknown;
		try {
			await fresh.workspaces.create({
				name: "Typos",
				dataSchema,
				representationSchema: {
					version: 1,
					collections: {
						shelf: {
							name: "Shelf",
							identity: "/id",
							collectionTemplateDocumentId: "Collection templat",
							bindings: {
								task: {
									schemaPath: "/$defs/task",
									detailTemplateDocumentId: "Task templat",
								},
							},
						},
					},
				},
			});
		} catch (error) {
			refusal = error;
		}
		expect(JSON.stringify(refusal)).toContain(
			'use the exact name \\"Collection template\\"',
		);
		expect(read).toEqual([]);
		vi.restoreAllMocks();
		await store.close();
	});
});

describe("StructuredWorkspaces writes judged on the current document", () => {
	it("refuses, and writes nothing, the template synchronization of an item document locked while the synchronization was under way", async () => {
		const {
			store,
			documents,
			documentStates,
			workspaces,
			workspace,
			template,
		} = await fixture();
		const item = await addTask(workspaces);
		await workspaces.openItem(workspace.id, item.documentName);
		await documents.change(template.name, (document) => {
			const page = document.pages[0];
			if (page) page.html = '<h1 data-id="title">{{ state.title }} v2</h1>';
		});
		const validate = documentStates.validateSchema.bind(documentStates);
		vi.spyOn(documentStates, "validateSchema").mockImplementation(
			async (...args) => {
				await documents.change(item.documentName, (document) => {
					document.meta.locked = true;
				});
				return await validate(...args);
			},
		);
		try {
			await expect(workspaces.syncTemplates("Delivery")).rejects.toThrow(
				`Document "${item.documentName}" is locked`,
			);
			const stored = await store.loadOne(item.documentName);
			expect(stored?.meta.locked).toBe(true);
			expect(JSON.stringify(stored?.pages)).not.toContain("v2");
		} finally {
			vi.restoreAllMocks();
			await store.close();
		}
	});

	/** Lock `name` right before the next modification the engine sends to it. */
	function lockOnNextChange(
		documents: ReturnType<typeof createDocuments>,
		name: string,
	) {
		const change = documents.change.bind(documents);
		let locked = false;
		vi.spyOn(documents, "change").mockImplementation((async (
			target: Parameters<typeof change>[0],
			mutate: Parameters<typeof change>[1],
		) => {
			if (!locked && target === name) {
				locked = true;
				await change(name, (document) => {
					document.meta.locked = true;
				});
			}
			return await change(target, mutate);
		}) as typeof documents.change);
	}

	it("refuses, and writes nothing, the template synchronization of a collection document locked while the synchronization was under way", async () => {
		const { store, documents, workspaces, workspace, collectionTemplate } =
			await fixture();
		const collection = (await workspaces.get(workspace.id))
			?.collectionDocuments[0];
		if (!collection) throw new Error("Collection document missing.");
		await documents.change(collectionTemplate.name, (document) => {
			const page = document.pages[0];
			if (page)
				page.html =
					'<main data-id="collection"><h1>v2</h1><section data-maket-structured-items="task"></section></main>';
		});
		lockOnNextChange(documents, collection.documentName);
		try {
			await expect(workspaces.syncTemplates("Delivery")).rejects.toThrow(
				`Document "${collection.documentName}" is locked`,
			);
			const stored = await store.loadOne(collection.documentName);
			expect(stored?.meta.locked).toBe(true);
			expect(JSON.stringify(stored?.pages)).not.toContain("v2");
		} finally {
			vi.restoreAllMocks();
			await store.close();
		}
	});

	it("refuses, and writes nothing, the definition update of a collection document and of an item document locked while the update was under way", async () => {
		for (const target of ["collection", "item"] as const) {
			const { store, documents, workspaces, workspace } = await fixture();
			const item = await addTask(workspaces);
			await workspaces.openItem(workspace.id, item.documentName);
			const collection = (await workspaces.get(workspace.id))
				?.collectionDocuments[0];
			if (!collection) throw new Error("Collection document missing.");
			const board = createDocument({
				name: "Board v2",
				canvas: {
					format: "A4",
					orientation: "portrait",
					w: 210,
					h: 297,
					bg: "#fff",
				},
				pages: [
					{
						name: "Board",
						elements: [],
						html: '<main data-id="collection"><h1>v2</h1><section data-maket-structured-items="task"></section></main>',
					},
				],
			});
			const detail = createDocument({
				name: "Task v2",
				canvas: board.canvas,
				pages: [
					{
						name: "Task",
						elements: [],
						html: '<h1 data-id="title">{{ state.title }} v2</h1>',
					},
				],
			});
			await documents.create(board);
			await documents.create(detail);
			const name =
				target === "collection" ? collection.documentName : item.documentName;
			lockOnNextChange(documents, name);
			try {
				await expect(
					workspaces.updateDefinition({
						workspace: workspace.name,
						expectedRevision: workspace.revision,
						representationSchema: {
							version: 1,
							collections: {
								backlog: {
									name: "Backlog",
									identity: "/id",
									collectionTemplateDocumentId: board.name,
									bindings: {
										task: {
											schemaPath: "/$defs/task",
											detailTemplateDocumentId: detail.name,
										},
									},
								},
							},
						},
					}),
				).rejects.toThrow(`Document "${name}" is locked`);
				const stored = await store.loadOne(name);
				expect(stored?.meta.locked, target).toBe(true);
				expect(JSON.stringify(stored?.pages), target).not.toContain("v2");
			} finally {
				vi.restoreAllMocks();
				await store.close();
			}
		}
	});

	it("opens a workspace whose locked collection document lost its state model, repairing it as before", async () => {
		const { store, documents, workspaces, workspace } = await fixture();
		const collection = (await workspaces.get(workspace.id))
			?.collectionDocuments[0];
		if (!collection) throw new Error("Collection document missing.");
		await documents.change(collection.documentName, (document) => {
			document.dataModel = "static";
			document.meta.locked = true;
		});
		expect((await store.loadOne(collection.documentName))?.dataModel).toBe(
			"static",
		);
		const rendered = await workspaces.renderCollection(workspace.id, "backlog");
		expect(rendered.name).toBe(collection.documentName);
		const stored = await store.loadOne(collection.documentName);
		expect(stored?.dataModel).toBe("state");
		expect(stored?.meta.locked).toBe(true);
		await store.close();
	});
});

const itemWindowsOf = new WeakMap<StructuredWorkspaces, ItemWindows>();

function structuredWorkspacesWithSources(
	deps: Omit<StructuredWorkspacesDeps, "itemSources" | "itemWindows">,
): StructuredWorkspaces {
	const itemSources = createItemSources(deps);
	const itemWindows = createItemWindows({ ...deps, itemSources });
	const workspaces = createStructuredWorkspaces({
		...deps,
		itemSources,
		itemWindows,
	});
	itemWindowsOf.set(workspaces, itemWindows);
	return workspaces;
}

/** The collection windows of an engine built by structuredWorkspacesWithSources. */
function windowsOf(workspaces: StructuredWorkspaces): ItemWindows {
	const windows = itemWindowsOf.get(workspaces);
	if (!windows) throw new Error("engine built without item windows");
	return windows;
}
