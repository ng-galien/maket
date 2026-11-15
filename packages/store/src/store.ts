import type { AnnotationRepository } from "./annotation-repository.js";
import type { AssetRepository } from "./asset-repository.js";
import type { CharteRepository } from "./charte-repository.js";
import type { CollectionCursorRepository } from "./collection-cursor-repository.js";
import type { CollectionRepository } from "./collection-repository.js";
import type { DocumentRepository } from "./document-repository.js";
import type { DocumentStateRepository } from "./document-state-repository.js";
import type { StructuredWorkspaceRepository } from "./structured-workspace-repository.js";

export interface Store
	extends DocumentRepository,
		CharteRepository,
		CollectionRepository,
		CollectionCursorRepository,
		DocumentStateRepository,
		StructuredWorkspaceRepository,
		AssetRepository,
		AnnotationRepository {
	transaction<T>(operation: () => T): T;
	close(): void;
}
