import { createDocument } from "@maket/store";
import { createSQLiteStore } from "@maket/store-sqlite";
import { describe, expect, it, vi } from "vitest";
import { createBus } from "./bus.js";
import { createCollections } from "./collections.js";
import { createDocumentStates } from "./document-states.js";
import { createDocuments } from "./documents.js";
import { createStateRenderSlots } from "./state-render-slots.js";
import { createStateRenderer } from "./state-renderer.js";

const schema = {
	type: "object",
	properties: {
		title: { type: "string" },
		done: { type: "boolean" },
	},
	required: ["title", "done"],
	additionalProperties: false,
};

async function fixture() {
	const store = createSQLiteStore(":memory:");
	const bus = createBus();
	const documents = createDocuments({ store });
	const doc = createDocument({
		name: "audit",
		canvas: {
			format: "A4",
			orientation: "portrait",
			w: 210,
			h: 297,
			bg: "#fff",
		},
		pages: [
			{
				name: "Checklist",
				elements: [],
				html: "<h1>{{ state.title }}</h1>",
			},
		],
	});
	await documents.create(doc);
	const states = createDocumentStates({ store, documents, bus });
	return { store, bus, documents, doc, states };
}

describe("DocumentStates", () => {
	it("leaves a document already backed by state unwritten when its state is mirrored again, in memory or not", async () => {
		for (const size of [64, 1]) {
			const store = createSQLiteStore(":memory:");
			const bus = createBus();
			const documents = createDocuments({
				store,
				config: { DOCUMENT_CACHE_SIZE: size },
			});
			await documents.create(
				createDocument({
					name: "audit",
					canvas: {
						format: "A4",
						orientation: "portrait",
						w: 210,
						h: 297,
						bg: "#fff",
					},
					pages: [{ elements: [], html: "<h1>{{ state.title }}</h1>" }],
				}),
			);
			const states = createDocumentStates({ store, documents, bus });
			await states.initialize("audit", schema, { title: "Audit", done: false });
			expect((await store.loadOne("audit"))?.dataModel).toBe("state");
			await documents.create(
				createDocument({
					name: "other",
					canvas: {
						format: "A4",
						orientation: "portrait",
						w: 210,
						h: 297,
						bg: "#fff",
					},
				}),
			);
			const saveDoc = vi.spyOn(store, "saveDoc");
			const current = await store.loadCurrentDocumentState(
				(await store.loadOne("audit"))?.id ?? "",
			);
			await states.mirror(
				"audit",
				(current?.revision ?? 0) + 1,
				schema,
				{ title: "Mirrored", done: true },
				{ announce: false },
			);
			expect(saveDoc).not.toHaveBeenCalled();
			expect((await store.loadOne("audit"))?.dataModel).toBe("state");
			await store.close();
		}
	});

	it("renders JSON Forms pages and exposes their generated controls to state patches", async () => {
		const { store, documents, doc, states } = await fixture();
		const page = doc.pages[0];
		if (!page) throw new Error("Fixture page missing.");
		page.html = undefined;
		page.jsonForms = {
			uischema: {
				type: "VerticalLayout",
				elements: [
					{ type: "Control", scope: "#/properties/title" },
					{ type: "Control", scope: "#/properties/done" },
				],
			},
		};
		await states.initialize("audit", schema, { title: "Audit", done: false });
		await documents.change(doc.name, () => undefined);

		const renderer = createStateRenderer({ documentStates: states });
		const rendered = (await renderer.render(doc)).pages[0]?.html ?? "";
		expect(rendered).toContain("data-maket-json-forms");
		expect(rendered).toContain('data-maket-path="/title"');
		expect(rendered).toContain('value="Audit"');

		const updated = await states.patchTerminal("audit", 1, {
			op: "replace",
			path: "/title",
			value: "Ready",
		});
		expect(updated.data.title).toBe("Ready");
		expect((await renderer.render(doc)).pages[0]?.html).toContain(
			'value="Ready"',
		);
		await store.close();
	});

	it("rejects an incompatible binding before attaching or changing state", async () => {
		const { store, doc, states } = await fixture();
		const page = doc.pages[0];
		if (!page) throw new Error("Fixture page missing.");
		page.html =
			'<label><input type="checkbox" data-maket-bind="state.title">Title</label>';

		await expect(
			states.initialize("audit", schema, { title: "Audit", done: false }),
		).rejects.toThrow(/requires a boolean/);
		expect(doc.dataModel).toBe("static");
		expect(await store.loadDocumentState(doc.id)).toBeNull();

		page.html =
			'<label><input type="checkbox" data-maket-bind="state.done">Done</label>';
		await states.initialize("audit", schema, { title: "Audit", done: false });
		const incompatibleSchema = {
			...schema,
			properties: { ...schema.properties, done: { type: "string" } },
		};
		await expect(
			states.changeSchema("audit", 1, incompatibleSchema, {
				title: "Audit",
				done: "no",
			}),
		).rejects.toThrow(/requires a boolean/);
		expect((await states.get("audit"))?.current).toMatchObject({
			revision: 1,
			data: { done: false },
		});
		await store.close();
	});

	it("rejects an invalid binding in an empty Mustache loop before attaching state", async () => {
		const { store, doc, states } = await fixture();
		const page = doc.pages[0];
		if (!page) throw new Error("Fixture page missing.");
		page.html =
			'{{#state.items}}<input type="checkbox" data-maket-bind="title">{{/state.items}}';
		const listSchema = {
			type: "object",
			properties: {
				items: {
					type: "array",
					items: {
						type: "object",
						properties: { title: { type: "string" } },
					},
				},
			},
		};

		await expect(
			states.initialize("audit", listSchema, { items: [] }),
		).rejects.toThrow(/requires a boolean/);
		expect(doc.dataModel).toBe("static");
		expect(await store.loadDocumentState(doc.id)).toBeNull();
		await store.close();
	});

	it("rejects select option drift during schema changes atomically", async () => {
		const { store, doc, states } = await fixture();
		const page = doc.pages[0];
		if (!page) throw new Error("Fixture page missing.");
		page.html =
			'<select data-maket-bind="state.status"><option value="todo">À faire</option><option value="done">Fait</option></select>';
		const selectSchema = {
			type: "object",
			properties: {
				title: { type: "string" },
				done: { type: "boolean" },
				status: { type: "string", enum: ["todo", "done"] },
			},
			required: ["title", "done", "status"],
			additionalProperties: false,
		};
		await states.initialize("audit", selectSchema, {
			title: "Audit",
			done: false,
			status: "todo",
		});

		const incompatibleSchema = {
			...selectSchema,
			properties: {
				...selectSchema.properties,
				status: { type: "string", enum: ["todo"] },
			},
		};
		await expect(
			states.changeSchema("audit", 1, incompatibleSchema, {
				title: "Audit",
				done: false,
				status: "todo",
			}),
		).rejects.toThrow(/non-enum option value "done"/);
		expect((await states.get("audit"))?.current).toMatchObject({
			revision: 1,
			data: { status: "todo" },
		});
		await store.close();
	});

	it("stores immutable snapshots and restores as a new revision", async () => {
		const { store, bus, doc, states } = await fixture();
		const changed = vi.fn();
		const toast = vi.fn();
		bus.on("document-state:changed", changed);
		bus.on("toast", toast);

		const initial = await states.initialize("audit", schema, {
			title: "Opening audit",
			done: false,
		});
		expect(initial.current.revision).toBe(1);
		expect(doc.dataModel).toBe("state");
		expect(
			(await createStateRenderer({ documentStates: states }).render(doc))
				.pages[0]?.html,
		).toBe("<h1>Opening audit</h1>");

		const second = await states.update("audit", 1, {
			title: "Opening audit",
			done: true,
		});
		expect(second.revision).toBe(2);
		const restored = await states.restore("audit", 1, 2);
		expect(restored).toMatchObject({
			revision: 3,
			data: { title: "Opening audit", done: false },
		});
		expect(
			(await states.history("audit")).map((revision) => revision.revision),
		).toEqual([3, 2, 1]);
		expect((await states.revision("audit", 2))?.data).toEqual({
			title: "Opening audit",
			done: true,
		});
		expect(changed).toHaveBeenCalledTimes(3);
		expect(toast).not.toHaveBeenCalled();
		expect((await store.loadOne("audit"))?.dataModel).toBe("state");
		await expect(
			states.update("audit", 2, { title: "stale", done: true }),
		).rejects.toThrow(/expected 2, current 3/);
		await store.close();
	});

	it("versions schema changes and restores schema plus data together", async () => {
		const { store, bus, doc, states } = await fixture();
		const changed = vi.fn();
		bus.on("document-state:changed", changed);
		const page = doc.pages[0];
		if (!page) throw new Error("Fixture page missing.");
		page.html =
			'<h1>{{ state.title }}</h1><p>{{ state.priority }}</p><button type="button" data-maket-bind="state.done">Edit</button>';
		await states.initialize("audit", schema, { title: "Audit", done: false });

		const patched = await states.patch("audit", 1, [
			{ op: "replace", path: "/done", value: true },
		]);
		expect(patched).toMatchObject({ revision: 2, data: { done: true } });
		expect(changed).toHaveBeenLastCalledWith(
			expect.objectContaining({ revision: 2, paths: ["/done"] }),
		);

		const nextSchema = {
			...schema,
			properties: {
				...schema.properties,
				priority: { type: "number" },
			},
			required: [...schema.required, "priority"],
		};
		await expect(states.validateSchema("audit", nextSchema)).rejects.toThrow(
			/priority/,
		);
		await states.validateSchema("audit", nextSchema, {
			title: "Audit",
			done: true,
			priority: 2,
		});
		await expect(states.changeSchema("audit", 2, nextSchema)).rejects.toThrow(
			/priority/,
		);
		const changedSchema = await states.changeSchema("audit", 2, nextSchema, {
			title: "Audit prioritized",
			done: true,
			priority: 2,
		});
		expect(changedSchema).toMatchObject({
			revision: 3,
			schema: nextSchema,
			data: { title: "Audit prioritized", done: true, priority: 2 },
		});
		expect((await states.get("audit"))?.definition.schema).toEqual(nextSchema);
		expect(
			(await createStateRenderer({ documentStates: states }).render(doc))
				.pages[0]?.html,
		).toContain('data-maket-path="/done" data-maket-type="boolean"');
		expect((await states.revision("audit", 1))?.schema).toEqual(schema);
		expect(await states.history("audit")).toHaveLength(3);
		await expect(
			states.changeSchema("audit", 2, schema, {
				title: "Stale",
				done: false,
			}),
		).rejects.toThrow(/expected 2, current 3/);

		const restored = await states.restore("audit", 1, 3);
		expect(restored).toMatchObject({
			revision: 4,
			schema,
			data: { title: "Audit", done: false },
		});
		expect((await states.get("audit"))?.definition.schema).toEqual(schema);
		expect(
			(await createStateRenderer({ documentStates: states }).render(doc))
				.pages[0]?.html,
		).toContain('data-maket-path="/done" data-maket-type="boolean"');
		expect(changed).toHaveBeenLastCalledWith(
			expect.objectContaining({
				revision: 4,
				paths: [""],
				schemaChanged: true,
			}),
		);
		await store.close();
	});

	it("projects only pages whose state dependencies intersect a patch", async () => {
		const { store, doc, states } = await fixture();
		doc.pages.push(
			{
				id: "done-page",
				name: "Done",
				elements: [],
				html: '<input type="checkbox" data-maket-bind="state.done">',
			},
			{ id: "static-page", name: "Static", elements: [], html: "Always" },
		);
		await states.initialize("audit", schema, { title: "Audit", done: false });
		const renderer = createStateRenderer({ documentStates: states });

		expect((await renderer.renderPages(doc, ["/done"])).pages).toEqual([
			expect.objectContaining({
				index: 1,
				html: expect.stringContaining('data-maket-path="/done"'),
			}),
		]);
		expect((await renderer.renderPages(doc, ["/title"])).pages).toEqual([
			{ index: 0, html: "<h1>Audit</h1>" },
		]);
		await store.close();
	});

	it("falls back to a full page projection when a patch removes a binding", async () => {
		const { store, bus, states } = await fixture();
		const changed = vi.fn();
		bus.on("document-state:changed", changed);
		await states.initialize(
			"audit",
			{ ...schema, required: ["done"] },
			{ title: "Temporary", done: false },
		);

		await states.patch("audit", 1, [{ op: "remove", path: "/title" }]);

		expect(changed).toHaveBeenLastCalledWith(
			expect.objectContaining({ revision: 2, paths: [""] }),
		);
		await store.close();
	});

	it("rejects invalid data and keeps collection documents separate", async () => {
		const { store, bus, documents, states } = await fixture();
		await expect(
			states.initialize("audit", schema, { title: "Incomplete" }),
		).rejects.toThrow(/done/);

		const collections = createCollections({ store, documents, bus });
		await collections.create("clients", {
			type: "object",
			properties: { name: { type: "string" } },
		});
		await collections.bindPage("audit", 0, "clients");
		await expect(
			states.initialize("audit", schema, { title: "Audit", done: false }),
		).rejects.toThrow(/collection data model/);
		await store.close();
	});

	it("rejects an unsafe template before attaching state", async () => {
		const { store, doc, states } = await fixture();
		const page = doc.pages[0];
		if (!page) throw new Error("Fixture page missing.");
		page.html = "{{#state.items}}{{{label}}}{{/state.items}}";

		await expect(
			states.initialize("audit", schema, {
				title: "Audit",
				done: false,
			}),
		).rejects.toThrow(/escaped values/);
		expect(doc.dataModel).toBe("static");
		expect(await store.loadDocumentState(doc.id)).toBeNull();
		await store.close();
	});

	it("prevents collection bindings after state initialization", async () => {
		const { store, bus, documents, states } = await fixture();
		await states.initialize("audit", schema, { title: "Audit", done: false });
		const collections = createCollections({ store, documents, bus });
		await collections.create("clients", {
			type: "object",
			properties: { name: { type: "string" } },
		});
		await expect(collections.bindPage("audit", 0, "clients")).rejects.toThrow(
			/state-backed/,
		);
		await store.close();
	});
});

describe("DocumentStates live edits", () => {
	it("accepts a live edit of a value bound to a textarea", async () => {
		const { store, doc, states } = await fixture();
		const page = doc.pages[0];
		if (!page) throw new Error("Fixture page missing.");
		page.html =
			'<textarea data-id="note" data-maket-bind="state.title"></textarea>';
		await states.initialize("audit", schema, {
			title: "First line",
			done: false,
		});
		const renderer = createStateRenderer({ documentStates: states });
		expect((await renderer.render(doc)).pages[0]?.html).toContain(
			'data-maket-path="/title" data-maket-type="string">First line</textarea>',
		);

		const updated = await states.patchTerminal("audit", 1, {
			op: "replace",
			path: "/title",
			value: "First line\nSecond line",
		});

		expect(updated.data.title).toBe("First line\nSecond line");
		expect((await renderer.render(doc)).pages[0]?.html).toContain(
			">First line\nSecond line</textarea>",
		);
		await store.close();
	});

	it("accepts the value a bound action button declares and refuses a button whose value does not fit", async () => {
		const { store, doc, states } = await fixture();
		const page = doc.pages[0];
		if (!page) throw new Error("Fixture page missing.");
		page.html =
			'<button type="button" data-maket-action="set" data-maket-bind="state.done" data-maket-value="maybe">Done</button>';
		await expect(
			states.initialize("audit", schema, { title: "Audit", done: false }),
		).rejects.toThrow(/not a valid boolean value/);

		page.html =
			'<button type="button" data-maket-action="set" data-maket-bind="state.done" data-maket-value="true">Done</button>';
		await states.initialize("audit", schema, { title: "Audit", done: false });
		const updated = await states.patchTerminal("audit", 1, {
			op: "replace",
			path: "/done",
			value: true,
		});

		expect(updated.data.done).toBe(true);
		await store.close();
	});

	it("re-renders a select whose options come from a state list when the list changes", async () => {
		const { store, doc, states } = await fixture();
		const page = doc.pages[0];
		if (!page) throw new Error("Fixture page missing.");
		page.html =
			'<select data-maket-bind="state.agent" data-maket-options="state.agents"></select>';
		const listSchema = {
			type: "object",
			properties: {
				agent: { type: "string" },
				agents: { type: "array", items: { type: "string" } },
			},
			required: ["agent", "agents"],
		};
		await states.initialize("audit", listSchema, {
			agent: "builder",
			agents: ["builder"],
		});
		const renderer = createStateRenderer({ documentStates: states });

		await states.patch("audit", 1, [
			{ op: "add", path: "/agents/-", value: "reviewer" },
		]);
		expect(
			(await renderer.renderPages(doc, ["/agents/1"])).pages[0]?.html,
		).toContain('<option value="reviewer">reviewer</option>');
		const updated = await states.patchTerminal("audit", 2, {
			op: "replace",
			path: "/agent",
			value: "reviewer",
		});

		expect(updated.data.agent).toBe("reviewer");
		expect((await renderer.render(doc)).pages[0]?.html).toContain(
			'<option value="reviewer" selected>reviewer</option>',
		);
		await store.close();
	});
});

describe("DocumentStates render slots", () => {
	const flowSchema = {
		type: "object",
		properties: {
			flow: { type: "string", format: "maket-mermaid" },
			steps: {
				type: "array",
				items: {
					type: "object",
					properties: {
						name: { type: "string" },
						flow: { type: "string", format: "maket-mermaid" },
					},
				},
			},
		},
	};

	async function slotFixture() {
		const context = await fixture();
		const page = context.doc.pages[0];
		if (!page) throw new Error("Fixture page missing.");
		page.html =
			'<div data-maket-render="mermaid" data-maket-from="state.flow"></div>{{#state.steps}}<h2>{{name}}</h2><figure data-maket-render="mermaid" data-maket-from="flow"></figure>{{/state.steps}}';
		await context.documents.change(context.doc.name, () => undefined);
		return context;
	}

	it("draws the slot of the document and one diagram per list element", async () => {
		const { store, documents, doc, states } = await slotFixture();
		await states.initialize("audit", flowSchema, {
			flow: "flowchart LR\n  Draft --> Review",
			steps: [
				{ name: "One", flow: "flowchart LR\n  A1 --> B1" },
				{ name: "Two", flow: "flowchart LR\n  A2 --> B2" },
			],
		});
		const renderer = createStateRenderer({
			documentStates: states,
			stateRenderSlots: createStateRenderSlots({ documents }),
		});
		const html = (await renderer.render(doc)).pages[0]?.html ?? "";
		expect(html.match(/<svg/g)).toHaveLength(3);
		expect(html).toMatch(
			/<div data-maket-render="mermaid" data-maket-from="state.flow"><svg[\s\S]*Review[\s\S]*<\/svg><\/div>/,
		);
		expect(html).toMatch(/<figure[^>]*><svg[\s\S]*A2[\s\S]*<\/svg><\/figure>/);

		await states.patch("audit", 1, [
			{
				op: "replace",
				path: "/flow",
				value: "flowchart LR\n  Draft --> Signed",
			},
		]);
		const changed = (await renderer.render(doc)).pages[0]?.html ?? "";
		expect(changed).toContain("Signed");
		expect(changed).not.toContain("Review");
		await store.close();
	});

	it("refuses a source Mermaid cannot draw at init, update and patch, naming the path, and writes nothing", async () => {
		const { store, states } = await slotFixture();
		await expect(
			states.initialize("audit", flowSchema, { flow: "not a diagram" }),
		).rejects.toThrow(
			/^State value \/flow \(format maket-mermaid\) is not a Mermaid diagram Maket can draw: Invalid mermaid header: "not a diagram"\..* Fix: write a Mermaid source/,
		);
		expect(await states.get("audit")).toBeNull();

		await states.initialize("audit", flowSchema, {
			flow: "flowchart LR\n  A --> B",
		});
		await expect(
			states.update("audit", 1, {
				flow: "flowchart LR\n  A --> B",
				steps: [{ name: "x", flow: "flowchart LR\n  style A fill:#f00" }],
			}),
		).rejects.toThrow(
			/State value \/steps\/0\/flow \(format maket-mermaid\) is not a Mermaid diagram Maket can draw: Mermaid styling directives are not supported\./,
		);
		await expect(
			states.patch("audit", 1, [
				{ op: "replace", path: "/flow", value: "sequence nope" },
			]),
		).rejects.toThrow(/State value \/flow .*Fix:/);
		expect((await states.get("audit"))?.current.revision).toBe(1);
		expect((await states.get("audit"))?.current.data).toEqual({
			flow: "flowchart LR\n  A --> B",
		});
		await store.close();
	});
});
