import type { PendingMessage } from "@maket/shared";

export interface AnnotationRepository {
	/** Save an annotation; answers the id of its document, null for a
	 * workspace-wide note. */
	saveAnnotation(annotation: PendingMessage): Promise<string | null>;
	loadAnnotations(): Promise<PendingMessage[]>;
	deleteAnnotations(ids: string[]): Promise<string[]>;
	updateAnnotationText(
		id: string,
		text: string,
		editedAt: number,
	): Promise<boolean>;
}
