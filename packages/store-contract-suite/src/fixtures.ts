import type { DocumentStateSchema } from "@maket/shared";
import {
	createDocument,
	type Document,
	type DocumentInit,
	type NewStructuredWorkspace,
	type Store,
} from "@maket/store";

export const secondsFormat = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
export const millisecondsFormat =
	/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}$/;

export function makeDoc(
	name: string,
	init: Partial<DocumentInit> = {},
): Document {
	return createDocument({
		name,
		canvas: {
			format: "A4",
			orientation: "portrait",
			w: 210,
			h: 297,
			bg: "#fff",
		},
		...init,
	});
}

export const stateSchema: DocumentStateSchema = {
	type: "object",
	properties: { title: { type: "string" } },
	required: ["title"],
};

export function workspace(
	id: string,
	init: Partial<NewStructuredWorkspace> = {},
): NewStructuredWorkspace {
	return {
		id,
		name: `Workspace ${id}`,
		dataSchema: { type: "object" },
		representationSchema: { version: 1, collections: {} },
		...init,
	};
}

export async function addItem(
	store: Store,
	workspaceId: string,
	id: string,
	data: Record<string, unknown> = { title: id },
	collectionId = "items",
) {
	return await store.addStructuredWorkspaceItem(workspaceId, {
		id,
		collectionId,
		bindingId: "item",
		documentId: `doc-${workspaceId}-${id}`,
		documentName: `Row ${workspaceId} ${id}`,
		data,
	});
}

export async function documentWithState(store: Store, name: string) {
	const doc = makeDoc(name);
	await store.saveDoc(doc);
	await store.initializeDocumentState(doc.id, stateSchema, { title: "first" });
	return doc;
}
