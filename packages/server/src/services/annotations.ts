/**
 * Persistent, server-owned user annotations exposed to the browser and agent.
 * The browser mirrors this state; it never replaces it on connection.
 */

import { MessageError } from "@maket/shared";
import type { Store } from "@maket/store";
import type { PendingMessage } from "../types.js";
import type { Bus } from "./bus.js";

export interface Annotations {
	create(annotation: PendingMessage): Promise<void>;
	forDoc(docName: string): Promise<PendingMessage[]>;
	forWorkspace(): Promise<PendingMessage[]>;
	all(): Promise<PendingMessage[]>;
	ack(ids: string[]): Promise<{ matched: string[]; unknown: string[] }>;
	/** Replaces the text of a pending note and marks it edited. Throws a
	 * MessageError when the note was acknowledged, is not a note, or the text
	 * is empty. */
	edit(id: string, text: string): Promise<PendingMessage>;
}

export interface AnnotationsDeps {
	bus: Bus;
	store: Store;
}

export function createAnnotations({
	bus,
	store,
}: AnnotationsDeps): Annotations {
	return {
		async create(annotation) {
			const { edited: _edited, editedAt: _editedAt, ...fresh } = annotation;
			const documentId = await store.saveAnnotation(fresh);
			await bus.emit("annotations:changed", documentId ? { documentId } : {});
		},
		async forDoc(docName) {
			return (await store.loadAnnotations()).filter(
				(annotation) => annotation.docName === docName,
			);
		},
		async forWorkspace() {
			return (await store.loadAnnotations()).filter(
				(annotation) => !annotation.docName,
			);
		},
		async all() {
			return await store.loadAnnotations();
		},
		async ack(ids) {
			if (ids.length === 0) return { matched: [], unknown: [] };
			const matched = await store.deleteAnnotations(ids);
			const matchedSet = new Set(matched);
			const unknown = ids.filter((id) => !matchedSet.has(id));
			if (matched.length > 0)
				await bus.emit("messages:acked", { ids: matched });
			return { matched, unknown };
		},
		async edit(id, text) {
			const next = text.trim();
			if (!next)
				throw new MessageError(
					"A message needs some text.",
					"msg_annotation_text_required",
				);
			const current = (await store.loadAnnotations()).find(
				(annotation) => annotation.id === id,
			);
			if (!current)
				throw new MessageError(
					`Message "${id}" is no longer pending: the agent already acknowledged it or it was deleted.`,
					"msg_annotation_not_found",
				);
			if (current.type !== "note")
				throw new MessageError(
					`Message "${id}" is a ${current.type} request; only notes carry editable text.`,
					"msg_annotation_not_editable",
				);
			if (current.text === next) return current;
			const editedAt = Date.now();
			await store.updateAnnotationText(id, next, editedAt);
			await bus.emit("annotations:changed", {});
			return { ...current, text: next, edited: true, editedAt };
		},
	};
}
