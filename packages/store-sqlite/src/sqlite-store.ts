import { DatabaseSync } from "node:sqlite";
import type { Store } from "@maket/store";
import { createAnnotationRepository } from "./annotation-repository.js";
import { createAssetRepository } from "./asset-repository.js";
import { createCharteRepository } from "./charte-repository.js";
import { createCollectionCursorRepository } from "./collection-cursor-repository.js";
import { createCollectionRepository } from "./collection-repository.js";
import { createDocumentRepository } from "./document-repository.js";
import { createDocumentStateRepository } from "./document-state-repository.js";
import { initializeSQLiteSchema } from "./schema.js";
import { createStructuredWorkspaceRepository } from "./structured-workspace-repository.js";

// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
// Store composition intentionally assembles every focused SQLite repository.
export function createSQLiteStore(dbPath: string): Store {
	const db = new DatabaseSync(dbPath);
	db.exec("PRAGMA journal_mode = WAL;");
	db.exec("PRAGMA foreign_keys = ON;");
	initializeSQLiteSchema(db);

	return {
		...createDocumentRepository(db),
		...createCharteRepository(db),
		...createCollectionRepository(db),
		...createCollectionCursorRepository(db),
		...createDocumentStateRepository(db),
		...createStructuredWorkspaceRepository(db),
		...createAssetRepository(db),
		...createAnnotationRepository(db),
		transaction(operation) {
			db.exec("SAVEPOINT maket_store");
			try {
				const result = operation();
				db.exec("RELEASE maket_store");
				return result;
			} catch (error) {
				db.exec("ROLLBACK TO maket_store; RELEASE maket_store");
				throw error;
			}
		},
		close() {
			db.close();
		},
	};
}
