import { createDocument } from "@maket/store";
import { createSQLiteStore } from "@maket/store-sqlite";
import { describe, expect, it, vi } from "vitest";
import { createAnnotations } from "./annotations.js";
import { createBus } from "./bus.js";

describe("annotations persistence boundary", () => {
	it("survives service recreation and preserves document scope", async () => {
		const store = createSQLiteStore(":memory:");
		const bus = createBus();
		await store.saveDoc(
			createDocument({
				name: "poster",
				canvas: {
					format: "A4",
					orientation: "portrait",
					w: 210,
					h: 297,
					bg: "#fff",
				},
			}),
		);

		await createAnnotations({ bus, store }).create({
			id: "note-1",
			docName: "poster",
			pageIndex: 0,
			elementId: "title",
			type: "note",
			text: "Make it larger",
			ts: 42,
		});

		const reloaded = createAnnotations({ bus, store });
		expect(await reloaded.forDoc("poster")).toEqual([
			{
				id: "note-1",
				docName: "poster",
				pageIndex: 0,
				elementId: "title",
				type: "note",
				text: "Make it larger",
				ts: 42,
			},
		]);
		await store.close();
	});

	it("cascades document deletion without touching workspace annotations", async () => {
		const store = createSQLiteStore(":memory:");
		const bus = createBus();
		const doc = createDocument({
			name: "poster",
			canvas: {
				format: "A4",
				orientation: "portrait",
				w: 210,
				h: 297,
				bg: "#fff",
			},
		});
		await store.saveDoc(doc);
		const annotations = createAnnotations({ bus, store });
		await annotations.create({
			id: "doc-note",
			docName: "poster",
			type: "note",
		});
		await annotations.create({ id: "workspace-note", type: "classify-images" });

		await store.deleteDoc("poster");

		expect((await annotations.all()).map((message) => message.id)).toEqual([
			"workspace-note",
		]);
		await store.close();
	});

	it("separates workspace requests and treats an empty acknowledgement as a no-op", async () => {
		const store = createSQLiteStore(":memory:");
		const bus = createBus();
		const annotations = createAnnotations({ bus, store });
		await annotations.create({ id: "workspace-note", type: "classify-images" });
		const acknowledged: unknown[] = [];
		bus.on("messages:acked", (event) => acknowledged.push(event));

		expect(await annotations.forWorkspace()).toEqual([
			expect.objectContaining({
				id: "workspace-note",
				type: "classify-images",
			}),
		]);
		expect(await annotations.ack([])).toEqual({ matched: [], unknown: [] });
		expect(acknowledged).toEqual([]);
		await store.close();
	});

	it("edits a pending note, marks it edited, and refuses an edit once acknowledged", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(5_000);
		const store = createSQLiteStore(":memory:");
		const bus = createBus();
		const annotations = createAnnotations({ bus, store });
		const changes: unknown[] = [];
		bus.on("annotations:changed", (event) => changes.push(event));
		await annotations.create({
			id: "note-1",
			type: "note",
			text: "Make it larger",
			ts: 42,
			edited: true,
			editedAt: 1,
		});
		expect((await annotations.all())[0]).not.toHaveProperty("edited");

		expect(
			await annotations.edit("note-1", "  Make it smaller  "),
		).toMatchObject({
			text: "Make it smaller",
			edited: true,
			editedAt: 5_000,
		});
		expect(await createAnnotations({ bus, store }).all()).toEqual([
			{
				id: "note-1",
				type: "note",
				text: "Make it smaller",
				ts: 42,
				edited: true,
				editedAt: 5_000,
			},
		]);
		expect(changes).toHaveLength(2);

		await expect(annotations.edit("note-1", "   ")).rejects.toThrow(
			expect.objectContaining({
				localized: { key: "msg_annotation_text_required" },
			}),
		);
		expect(await annotations.ack(["note-1"])).toEqual({
			matched: ["note-1"],
			unknown: [],
		});
		expect(await annotations.all()).toEqual([]);
		await expect(annotations.edit("note-1", "Too late")).rejects.toThrow(
			expect.objectContaining({
				localized: { key: "msg_annotation_not_found" },
			}),
		);
		vi.useRealTimers();
		await store.close();
	});

	it("deletes a note through acknowledgement and keeps requests without text read-only", async () => {
		const store = createSQLiteStore(":memory:");
		const bus = createBus();
		const annotations = createAnnotations({ bus, store });
		await annotations.create({ id: "note-2", type: "note", text: "Drop me" });
		await annotations.create({
			id: "request",
			type: "classify-images",
			text: "x",
		});

		await expect(annotations.edit("request", "Other")).rejects.toThrow(
			expect.objectContaining({
				localized: { key: "msg_annotation_not_editable" },
			}),
		);
		await annotations.ack(["note-2"]);
		expect((await annotations.all()).map((message) => message.id)).toEqual([
			"request",
		]);
		await store.close();
	});
});
