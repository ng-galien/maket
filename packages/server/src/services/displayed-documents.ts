/**
 * displayedDocuments — the documents the application declares on screen,
 * by name, kept apart from the documents themselves. The application
 * replaces the whole list with each `workspace_update`; renames and
 * deletions follow on the bus.
 */

import type { Bus } from "./bus.js";

export interface DisplayedDocuments {
	/** Replace the list with the names the application displays. */
	replace(names: readonly string[]): void;
	/** Whether the application displays the document `name`. */
	has(name: string): boolean;
}

export interface DisplayedDocumentsDeps {
	bus: Bus;
}

export function createDisplayedDocuments({
	bus,
}: DisplayedDocumentsDeps): DisplayedDocuments {
	let displayed = new Set<string>();
	bus.on("document:renamed", ({ oldName, docName }) => {
		if (!displayed.delete(oldName)) return;
		displayed.add(docName);
	});
	bus.on("document:deleted", ({ docName }) => {
		displayed.delete(docName);
	});
	return {
		replace(names) {
			displayed = new Set(names);
		},
		has: (name) => displayed.has(name),
	};
}
