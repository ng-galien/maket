import { createDocument } from "@maket/store";
import { createSQLiteStore } from "@maket/store-sqlite";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { describe, expect, it, vi } from "vitest";
import { resolveActivity } from "../core/activity-contract.js";
import { createBus } from "../services/bus.js";
import { createDocumentStateMutations } from "../services/document-state-mutations.js";
import { createDocumentStates } from "../services/document-states.js";
import { createDocuments } from "../services/documents.js";
import { createItemSources } from "../services/item-sources/item-sources.js";
import { createItemWindows } from "../services/item-windows.js";
import { createStateRenderer } from "../services/state-renderer.js";
import {
	createStructuredWorkspaces,
	type StructuredWorkspaces,
	type StructuredWorkspacesDeps,
} from "../services/structured-workspaces.js";
import { createMaketStateTool, statePack } from "./state.js";

function textOf(result: CallToolResult) {
	return result.content
		.filter(
			(item): item is Extract<typeof item, { type: "text" }> =>
				item.type === "text",
		)
		.map((item) => item.text)
		.join("\n");
}

async function counterFixture() {
	const store = createSQLiteStore(":memory:");
	const bus = createBus();
	const documents = createDocuments({ store });
	const doc = createDocument({
		name: "counter",
		canvas: {
			format: "A4",
			orientation: "portrait",
			w: 210,
			h: 297,
			bg: "#fff",
		},
		pages: [{ name: "Page", elements: [], html: "<p>{{ state.count }}</p>" }],
	});
	documents.all().set(doc.name, doc);
	await documents.persist(doc.name);
	const documentStates = createDocumentStates({ store, documents, bus });
	const documentStateMutations = createDocumentStateMutations({
		store,
		documents,
		documentStates,
		structuredWorkspaces: structuredWorkspacesWithSources({
			store,
			documents,
			documentStates,
			bus,
		}),
	});
	const tool = createMaketStateTool({
		documentStates,
		documentStateMutations,
		documents,
	});
	const call = (args: Record<string, unknown>) =>
		tool.handler({ doc: "counter", ...args }, {} as never);
	return { store, bus, doc, documentStates, call };
}

async function initCounter(
	call: Awaited<ReturnType<typeof counterFixture>>["call"],
) {
	const result = await call({
		action: "init",
		schema: {
			type: "object",
			properties: { count: { type: "integer" } },
			required: ["count"],
		},
		data: { count: 0 },
	});
	expect(result.isError).toBeUndefined();
}

async function patchCounter(
	call: Awaited<ReturnType<typeof counterFixture>>["call"],
	times: number,
	from: number,
) {
	for (let step = 0; step < times; step += 1) {
		const result = await call({
			action: "patch",
			expected_revision: from + step,
			patch: [{ op: "replace", path: "/count", value: from + step }],
		});
		expect(result.isError).toBeUndefined();
	}
}

function historyRevisions(text: string): number[] {
	return [...text.matchAll(/revision (\d+)/g)].map((match) => Number(match[1]));
}

describe("maket_state revision retention", () => {
	it("keeps the configured previous revisions besides the current state", async () => {
		const { store, call } = await counterFixture();
		await initCounter(call);
		const set = await call({ action: "set_retention", retention: 3 });
		expect(set.isError).toBeUndefined();
		expect(textOf(set)).toContain("keeps 3 previous revision(s)");

		await patchCounter(call, 3 + 2, 1);

		const history = await call({ action: "history" });
		expect(historyRevisions(textOf(history))).toEqual([6, 5, 4, 3]);
		const got = await call({ action: "get" });
		const state = JSON.parse(textOf(got));
		expect(got.structuredContent).toEqual(state);
		expect(state.retention).toBe(3);
		expect(state.current).toMatchObject({ revision: 6, data: { count: 5 } });
		const pruned = await call({ action: "revision", revision: 2 });
		expect(pruned.isError).toBe(true);
		const revision = await call({ action: "revision", revision: 3 });
		const kept = JSON.parse(textOf(revision));
		expect(revision.structuredContent).toEqual(kept);
		expect(kept.data).toEqual({ count: 2 });
		await store.close();
	});

	it("keeps the full history by default", async () => {
		const { store, call } = await counterFixture();
		await initCounter(call);

		await patchCounter(call, 5, 1);

		const history = await call({ action: "history" });
		expect(historyRevisions(textOf(history))).toEqual([6, 5, 4, 3, 2, 1]);
		expect(JSON.parse(textOf(await call({ action: "get" }))).retention).toBe(
			null,
		);
		await store.close();
	});

	it("keeps only the current state with retention 0 and prunes when it is set", async () => {
		const { store, bus, call } = await counterFixture();
		const retentionChanged = vi.fn();
		bus.on("document-state:retention-changed", retentionChanged);
		await initCounter(call);
		await patchCounter(call, 2, 1);

		const set = await call({ action: "set_retention", retention: 0 });
		expect(textOf(set)).toContain("2 older revision(s) deleted.");
		expect(retentionChanged).toHaveBeenCalledWith({
			docName: "counter",
			retention: 0,
			pruned: 2,
		});
		expect(
			resolveActivity("maket_state", {
				action: "set_retention",
				doc: "counter",
			}),
		).toEqual({ icon: "history", key: "bubble_maket_state_set_retention" });
		expect(historyRevisions(textOf(await call({ action: "history" })))).toEqual(
			[3],
		);
		await patchCounter(call, 2, 3);

		expect(historyRevisions(textOf(await call({ action: "history" })))).toEqual(
			[5],
		);
		const state = JSON.parse(textOf(await call({ action: "get" })));
		expect(state.current).toMatchObject({ revision: 5, data: { count: 4 } });
		await store.close();
	});

	it("restores unbounded history with null and rejects a missing retention", async () => {
		const { store, doc, call } = await counterFixture();
		await initCounter(call);
		await call({ action: "set_retention", retention: 0 });
		const missing = await call({ action: "set_retention" });
		expect(missing.isError).toBe(true);
		expect(textOf(missing)).toContain("retention is required");
		const negative = await call({ action: "set_retention", retention: -1 });
		expect(negative.isError).toBe(true);

		const reset = await call({ action: "set_retention", retention: null });
		expect(textOf(reset)).toContain("keeps its full revision history");
		await patchCounter(call, 2, 1);
		expect(historyRevisions(textOf(await call({ action: "history" })))).toEqual(
			[3, 2, 1],
		);

		doc.meta.locked = true;
		const locked = await call({ action: "set_retention", retention: 1 });
		expect(locked.isError).toBe(true);
		expect(textOf(locked)).toContain("is locked");
		await store.close();
	});
});

describe("maket_state revision retention on Workspace documents", () => {
	it("bounds the history of an item document; item changes leave the collection document state as initialized", async () => {
		const store = createSQLiteStore(":memory:");
		const bus = createBus();
		const documents = createDocuments({ store });
		const canvas = {
			format: "A4",
			orientation: "portrait" as const,
			w: 210,
			h: 297,
			bg: "#fff",
		};
		for (const document of [
			createDocument({
				name: "Topic detail",
				canvas,
				pages: [
					{ name: "Detail", elements: [], html: "<h1>{{ state.title }}</h1>" },
				],
			}),
			createDocument({
				name: "Topic board",
				canvas,
				pages: [{ name: "Board", elements: [], html: "<main></main>" }],
			}),
		]) {
			documents.all().set(document.name, document);
			await documents.persist(document.name);
		}
		const documentStates = createDocumentStates({ store, documents, bus });
		const workspaces = structuredWorkspacesWithSources({
			store,
			documents,
			documentStates,
			bus,
		});
		await workspaces.create({
			name: "Graph",
			dataSchema: {
				$defs: {
					topic: {
						type: "object",
						properties: { title: { type: "string" }, id: { type: "string" } },
						required: ["title", "id"],
					},
				},
			},
			representationSchema: {
				version: 1,
				collections: {
					topics: {
						name: "Topics",
						identity: "/id",
						collectionTemplateDocumentId: "Topic board",
						bindings: {
							topic: {
								schemaPath: "/$defs/topic",
								detailTemplateDocumentId: "Topic detail",
							},
						},
					},
				},
			},
		});
		const item = await workspaces.addItem({
			workspace: "Graph",
			itemId: "topic-1",
			collectionId: "topics",
			bindingId: "topic",
			documentName: "Topic one",
			data: { id: "topic-1", title: "v0" },
		});
		const workspaceId = (await workspaces.get("Graph"))?.id;
		if (!workspaceId) throw new Error("Workspace missing.");
		expect(
			await workspaces.openItem(workspaceId, item.documentName),
		).not.toBeNull();
		const projection = (await workspaces.get("Graph"))?.collectionDocuments[0]
			?.documentName;
		if (!projection) throw new Error("Collection projection missing.");
		const tool = createMaketStateTool({
			documentStates,
			documentStateMutations: createDocumentStateMutations({
				store,
				documents,
				documentStates,
				structuredWorkspaces: workspaces,
			}),
			documents,
		});
		for (const doc of [item.documentName, projection]) {
			const set = await tool.handler(
				{ action: "set_retention", doc, retention: 1 },
				{} as never,
			);
			expect(set.isError).toBeUndefined();
		}

		for (let step = 1; step <= 4; step += 1) {
			await workspaces.updateItem("Graph", "topic-1", step, {
				id: "topic-1",
				title: `v${step}`,
			});
		}

		const itemHistory = await documentStates.history(item.documentName);
		expect(itemHistory.map(({ revision }) => revision)).toEqual([5]);
		expect(itemHistory[0]?.data).toEqual({ id: "topic-1", title: "v4" });
		expect(
			await store.loadStructuredWorkspaceItem(workspaceId, "topic-1"),
		).toMatchObject({ revision: 5, data: { title: "v4" } });
		expect(await documentStates.history(projection)).toEqual([
			expect.objectContaining({ revision: 1, data: {} }),
		]);
		await store.close();
	});
});

describe("maket_state", () => {
	it("registers a dedicated state tool pack", () => {
		expect(statePack.declaresTools).toEqual(["maket_state"]);
		expect(statePack.requires).toEqual([
			"documentStates",
			"documentStateMutations",
			"documents",
		]);
	});

	it("runs the snapshot lifecycle through the MCP boundary", async () => {
		const store = createSQLiteStore(":memory:");
		const bus = createBus();
		const documents = createDocuments({ store });
		const doc = createDocument({
			name: "checklist",
			canvas: {
				format: "A4",
				orientation: "portrait",
				w: 210,
				h: 297,
				bg: "#fff",
			},
		});
		documents.all().set(doc.name, doc);
		await documents.persist(doc.name);
		const documentStates = createDocumentStates({ store, documents, bus });
		const documentStateMutations = createDocumentStateMutations({
			store,
			documents,
			documentStates,
			structuredWorkspaces: structuredWorkspacesWithSources({
				store,
				documents,
				documentStates,
				bus,
			}),
		});
		const tool = createMaketStateTool({
			documentStates,
			documentStateMutations,
			documents,
		});

		const initial = await tool.handler(
			{
				action: "init",
				doc: "checklist",
				schema: {
					type: "object",
					properties: { done: { type: "boolean" } },
					required: ["done"],
				},
				data: { done: false },
			},
			{} as never,
		);
		expect(textOf(initial)).toContain("revision 1");

		const updated = await tool.handler(
			{
				action: "update",
				doc: "checklist",
				expected_revision: 1,
				data: { done: true },
			},
			{} as never,
		);
		expect(textOf(updated)).toContain("revision 2");

		const patched = await tool.handler(
			{
				action: "patch",
				doc: "checklist",
				expected_revision: 2,
				patch: [{ op: "replace", path: "/done", value: false }],
			},
			{} as never,
		);
		expect(textOf(patched)).toContain("revision 3");

		const nextSchema = {
			type: "object",
			properties: {
				done: { type: "boolean" },
				label: { type: "string" },
			},
			required: ["done", "label"],
		};
		const validated = await tool.handler(
			{
				action: "validate_schema",
				doc: "checklist",
				schema: nextSchema,
				data: { done: false, label: "Open" },
			},
			{} as never,
		);
		expect(textOf(validated)).toContain("Schema is valid");
		const schemaChanged = await tool.handler(
			{
				action: "change_schema",
				doc: "checklist",
				expected_revision: 3,
				schema: nextSchema,
				data: { done: false, label: "Open" },
			},
			{} as never,
		);
		expect(textOf(schemaChanged)).toContain("revision 4");
		expect(await documentStates.revision("checklist", 4)).toMatchObject({
			schema: nextSchema,
			data: { done: false, label: "Open" },
		});
		const restored = await tool.handler(
			{
				action: "restore",
				doc: "checklist",
				revision: 3,
				expected_revision: 4,
			},
			{} as never,
		);
		expect(textOf(restored)).toContain("revision 5");
		expect((await documentStates.get("checklist"))?.current).toMatchObject({
			revision: 5,
			schema: {
				type: "object",
				properties: { done: { type: "boolean" } },
				required: ["done"],
			},
			data: { done: false },
		});

		doc.meta.locked = true;
		const locked = await tool.handler(
			{
				action: "update",
				doc: "checklist",
				expected_revision: 5,
				data: { done: false },
			},
			{} as never,
		);
		expect(locked.isError).toBe(true);
		expect(textOf(locked)).toContain("is locked");
		await store.close();
	});

	it("rejects derived collection writes and item data outside the workspace aggregate", async () => {
		const store = createSQLiteStore(":memory:");
		const bus = createBus();
		const documents = createDocuments({ store });
		const detailTemplate = createDocument({
			name: "Task detail",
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
					html: '<input type="text" data-maket-bind="state.kind">',
				},
			],
		});
		const collectionTemplate = createDocument({
			name: "Task collection",
			canvas: detailTemplate.canvas,
			pages: [{ name: "Tasks", elements: [], html: "<main></main>" }],
		});
		for (const document of [detailTemplate, collectionTemplate]) {
			documents.all().set(document.name, document);
			await documents.persist(document.name);
		}
		const documentStates = createDocumentStates({ store, documents, bus });
		const workspaces = structuredWorkspacesWithSources({
			store,
			documents,
			documentStates,
			bus,
		});
		await workspaces.create({
			name: "Delivery",
			dataSchema: {
				type: "object",
				properties: {
					kind: { const: "task" },
					title: { type: "string" },
					id: { type: "string" },
				},
				required: ["kind", "title", "id"],
				additionalProperties: false,
				$defs: {
					item: {
						type: "object",
						properties: {
							kind: { type: "string" },
							title: { type: "string" },
							id: { type: "string" },
						},
						required: ["kind", "title", "id"],
						additionalProperties: false,
					},
				},
			},
			representationSchema: {
				version: 1,
				collections: {
					backlog: {
						name: "Backlog",
						identity: "/id",
						collectionTemplateDocumentId: collectionTemplate.name,
						bindings: {
							task: {
								schemaPath: "/$defs/item",
								detailTemplateDocumentId: detailTemplate.name,
							},
						},
					},
				},
			},
		});
		const item = await workspaces.addItem({
			workspace: "Delivery",
			itemId: "task-1",
			collectionId: "backlog",
			bindingId: "task",
			documentName: "Ship",
			data: { id: "task-1", kind: "task", title: "Ship" },
		});
		const collectionName = (await workspaces.get("Delivery"))
			?.collectionDocuments[0]?.documentName;
		if (!collectionName) throw new Error("Collection document missing.");
		const workspaceId = (await workspaces.get("Delivery"))?.id;
		if (!workspaceId) throw new Error("Workspace missing.");
		expect(
			await workspaces.openItem(workspaceId, item.documentName),
		).not.toBeNull();
		const documentStateMutations = createDocumentStateMutations({
			store,
			documents,
			documentStates,
			structuredWorkspaces: workspaces,
		});
		const tool = createMaketStateTool({
			documentStates,
			documentStateMutations,
			documents,
		});

		const collectionWrite = await tool.handler(
			{
				action: "update",
				doc: collectionName,
				expected_revision: 1,
				data: { items: [] },
			},
			{} as never,
		);
		expect(collectionWrite.isError).toBe(true);
		expect(textOf(collectionWrite)).toContain("derived");
		expect((await documentStates.get(collectionName))?.current).toMatchObject({
			revision: 1,
			data: {},
		});

		const invalidItemWrite = await tool.handler(
			{
				action: "patch",
				doc: item.documentName,
				expected_revision: 1,
				patch: [{ op: "replace", path: "/kind", value: "decision" }],
			},
			{} as never,
		);
		expect(invalidItemWrite.isError).toBe(true);
		expect(textOf(invalidItemWrite)).toContain("Invalid item data");
		expect(
			(await documentStates.get(item.documentName))?.current,
		).toMatchObject({
			revision: 1,
			data: { kind: "task", title: "Ship" },
		});
		expect(
			await store.loadStructuredWorkspaceItem(workspaceId, "task-1"),
		).toMatchObject({ revision: 1, data: { kind: "task", title: "Ship" } });
		await store.close();
	});
});

describe("maket_state drawing from state", () => {
	it("re-renders an SVG bar width on patch and refuses a non-numeric value", async () => {
		const { store, doc, documentStates, call } = await counterFixture();
		const page = doc.pages[0];
		if (!page) throw new Error("Fixture page missing.");
		page.html =
			'<svg viewBox="0 0 100 10"><rect data-id="bar" height="10" width="{{ state.count }}"/></svg>';
		const stateRenderer = createStateRenderer({ documentStates });
		const init = await call({
			action: "init",
			schema: {
				type: "object",
				properties: { count: { type: ["integer", "string"] } },
				required: ["count"],
			},
			data: { count: 10 },
		});
		expect(init.isError).toBeUndefined();
		expect((await stateRenderer.render(doc)).pages[0]?.html).toContain(
			'width="10"',
		);

		const patched = await call({
			action: "patch",
			expected_revision: 1,
			patch: [{ op: "replace", path: "/count", value: 75 }],
		});
		expect(patched.isError).toBeUndefined();
		expect((await stateRenderer.renderPages(doc, ["/count"])).pages).toEqual([
			{
				index: 0,
				html: '<svg viewBox="0 0 100 10"><rect data-id="bar" height="10" width="75"/></svg>',
			},
		]);

		const refused = await call({
			action: "patch",
			expected_revision: 2,
			patch: [{ op: "replace", path: "/count", value: "full" }],
		});
		expect(refused.isError).toBe(true);
		expect(textOf(refused)).toContain(
			"Document state value in <rect width> must render",
		);
		expect((await documentStates.get("counter"))?.current.data).toEqual({
			count: 75,
		});
		await store.close();
	});
});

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
	return workspaces;
}
