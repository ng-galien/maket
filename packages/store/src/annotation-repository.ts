import type { PendingMessage } from "@maket/shared";

export interface AnnotationRepository {
	/** Save an annotation; answers the id of its document, null for a
	 * workspace-wide note. */
	saveAnnotation(annotation: PendingMessage): string | null;
	loadAnnotations(): PendingMessage[];
	deleteAnnotations(ids: string[]): string[];
	updateAnnotationText(id: string, text: string, editedAt: number): boolean;
}
