import { expect } from "vitest";
import { makeDoc } from "../fixtures.js";
import type { ContractCase } from "../subject.js";

export const annotationCases: ContractCase[] = [
	{
		name: "saves annotations on a document and on the workspace",
		covers: ["saveAnnotation", "loadAnnotations"],
		async run({ store }) {
			const doc = makeDoc("annotated");
			await store.saveDoc(doc);
			expect(
				await store.saveAnnotation({
					id: "a1",
					docName: "annotated",
					pageIndex: 0,
					elementId: "title",
					type: "note",
					text: "Bigger",
					position: "10,20",
					ts: 1000,
				}),
			).toBe(doc.id);
			expect(
				await store.saveAnnotation({ id: "a2", text: "Global", ts: 2000 }),
			).toBeNull();
			const saved = await store.loadAnnotations();
			expect(saved.find((note) => note.id === "a1")).toEqual({
				id: "a1",
				docName: "annotated",
				pageIndex: 0,
				elementId: "title",
				type: "note",
				text: "Bigger",
				position: "10,20",
				ts: 1000,
			});
			expect(saved.find((note) => note.id === "a2")).toEqual({
				id: "a2",
				type: "note",
				text: "Global",
				ts: 2000,
			});
		},
	},
	{
		name: "refuses an annotation on an unknown document",
		covers: ["saveAnnotation"],
		async run({ store }) {
			await expect(
				store.saveAnnotation({ id: "a1", docName: "absent", ts: 1 }),
			).rejects.toThrow('Document "absent" not found.');
			expect(await store.loadAnnotations()).toEqual([]);
		},
	},
	{
		name: "edits the text of an annotation and marks it edited",
		covers: ["updateAnnotationText"],
		async run({ store }) {
			await store.saveAnnotation({ id: "a1", text: "First", ts: 1 });
			expect(await store.updateAnnotationText("a1", "Second", 5000)).toBe(true);
			expect(await store.updateAnnotationText("absent", "x", 1)).toBe(false);
			expect(await store.loadAnnotations()).toEqual([
				{
					id: "a1",
					type: "note",
					text: "Second",
					ts: 1,
					edited: true,
					editedAt: 5000,
				},
			]);
		},
	},
	{
		name: "deletes annotations by id and with their document",
		covers: ["deleteAnnotations"],
		async run({ store }) {
			await store.saveDoc(makeDoc("annotated"));
			await store.saveAnnotation({ id: "a1", ts: 1 });
			await store.saveAnnotation({ id: "a2", ts: 2 });
			await store.saveAnnotation({ id: "a3", docName: "annotated", ts: 3 });
			expect(await store.deleteAnnotations(["a2", "absent"])).toEqual(["a2"]);
			await store.deleteDoc("annotated");
			expect((await store.loadAnnotations()).map((note) => note.id)).toEqual([
				"a1",
			]);
		},
	},
];
