// ============================================================
// @maket/store-postgres — the Store contract on PostgreSQL, one Store per
// tenant, tenants kept apart by the adapter and by row-level security.
// ============================================================

export {
	type InstallPostgresStoreOptions,
	installPostgresStore,
	type OpenedPostgresPool,
	type OpenPostgresPoolOptions,
	openPostgresPool,
	SERVER_APPLICATION_NAME,
} from "./open-store.js";
export {
	createPostgresStore,
	type PostgresStoreOptions,
} from "./postgres-store.js";
export {
	migratePostgresStore,
	POSTGRES_SCHEMA_VERSION,
	type PostgresStoreSchemaOptions,
} from "./schema.js";
