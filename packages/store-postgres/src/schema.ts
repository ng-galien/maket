import type { Pool, PoolClient } from "pg";

/** The schema version this package reads and writes. */
export const POSTGRES_SCHEMA_VERSION = 1;

/** Tables that carry a tenant, in creation order. */
export const TENANT_TABLES = [
	"documents",
	"pages",
	"chartes",
	"assets",
	"collections",
	"collection_rows",
	"collection_cursors",
	"document_states",
	"document_state_revisions",
	"structured_workspaces",
	"structured_workspace_items",
	"structured_workspace_sequences",
	"annotations",
] as const;

const SECONDS = "date_trunc('second', statement_timestamp())";
const MILLISECONDS = "date_trunc('milliseconds', statement_timestamp())";
const TENANT = `tenant_id text COLLATE "C" NOT NULL CHECK (tenant_id <> '')`;
const KEY = `text COLLATE "C" NOT NULL`;

const VERSION_1 = `
  CREATE TABLE maket.documents (
    ${TENANT},
    name        ${KEY},
    id          ${KEY},
    category    text NOT NULL DEFAULT 'general',
    data_model  text NOT NULL DEFAULT 'static',
    canvas      json NOT NULL,
    meta        json NOT NULL DEFAULT '{}',
    active_page double precision NOT NULL DEFAULT 0,
    next_id     double precision NOT NULL DEFAULT 1,
    pinned_at   text,
    created_at  timestamptz NOT NULL DEFAULT ${SECONDS},
    updated_at  timestamptz NOT NULL DEFAULT ${MILLISECONDS},
    PRIMARY KEY (tenant_id, name),
    UNIQUE (tenant_id, id)
  );
  CREATE TABLE maket.pages (
    ${TENANT},
    doc_name   ${KEY},
    idx        double precision NOT NULL,
    id         text NOT NULL,
    name       text NOT NULL DEFAULT 'Page 1',
    html       text,
    json_forms json,
    elements   json NOT NULL DEFAULT '[]',
    canvas     json,
    collection text,
    provenance json,
    PRIMARY KEY (tenant_id, doc_name, idx),
    FOREIGN KEY (tenant_id, doc_name) REFERENCES maket.documents (tenant_id, name)
      ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE
  );
  CREATE TABLE maket.chartes (
    ${TENANT},
    name       ${KEY},
    data       json NOT NULL DEFAULT '{}',
    created_at timestamptz NOT NULL DEFAULT ${SECONDS},
    updated_at timestamptz NOT NULL DEFAULT ${SECONDS},
    PRIMARY KEY (tenant_id, name)
  );
  CREATE TABLE maket.assets (
    ${TENANT},
    filename    ${KEY},
    title       text,
    description text,
    category    text,
    tags        json NOT NULL DEFAULT '[]',
    credit      text,
    width       double precision,
    height      double precision,
    orientation text,
    created_at  timestamptz NOT NULL DEFAULT ${SECONDS},
    PRIMARY KEY (tenant_id, filename)
  );
  CREATE TABLE maket.collections (
    ${TENANT},
    name        ${KEY},
    description text,
    schema      json NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT ${SECONDS},
    updated_at  timestamptz NOT NULL DEFAULT ${SECONDS},
    PRIMARY KEY (tenant_id, name)
  );
  CREATE TABLE maket.collection_rows (
    ${TENANT},
    collection_name ${KEY},
    id              ${KEY},
    position        double precision NOT NULL,
    data            json NOT NULL,
    created_at      timestamptz NOT NULL DEFAULT ${SECONDS},
    updated_at      timestamptz NOT NULL DEFAULT ${SECONDS},
    PRIMARY KEY (tenant_id, collection_name, id),
    UNIQUE (tenant_id, collection_name, position),
    FOREIGN KEY (tenant_id, collection_name) REFERENCES maket.collections (tenant_id, name)
      ON DELETE CASCADE
  );
  CREATE TABLE maket.collection_cursors (
    ${TENANT},
    document_id ${KEY},
    page_id     ${KEY},
    collection  text NOT NULL,
    mode        text NOT NULL CHECK (mode IN ('template', 'rendered', 'all')),
    member_id   text,
    updated_at  timestamptz NOT NULL DEFAULT ${MILLISECONDS},
    PRIMARY KEY (tenant_id, document_id, page_id),
    FOREIGN KEY (tenant_id, document_id) REFERENCES maket.documents (tenant_id, id)
      ON DELETE CASCADE
  );
  CREATE TABLE maket.document_states (
    ${TENANT},
    document_id ${KEY},
    schema      json NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT ${SECONDS},
    revision_retention bigint CHECK (revision_retention IS NULL OR revision_retention >= 0),
    PRIMARY KEY (tenant_id, document_id),
    FOREIGN KEY (tenant_id, document_id) REFERENCES maket.documents (tenant_id, id)
      ON DELETE CASCADE
  );
  CREATE TABLE maket.document_state_revisions (
    ${TENANT},
    document_id ${KEY},
    revision    bigint NOT NULL CHECK (revision > 0),
    schema      json NOT NULL,
    data        json NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT ${SECONDS},
    PRIMARY KEY (tenant_id, document_id, revision),
    FOREIGN KEY (tenant_id, document_id) REFERENCES maket.document_states (tenant_id, document_id)
      ON DELETE CASCADE
  );
  CREATE TABLE maket.structured_workspaces (
    ${TENANT},
    id                    ${KEY},
    name                  ${KEY},
    description           text,
    data_schema           json NOT NULL,
    representation_schema json NOT NULL,
    data_source           json,
    revision              bigint NOT NULL CHECK (revision > 0),
    created_at            timestamptz NOT NULL DEFAULT ${SECONDS},
    updated_at            timestamptz NOT NULL DEFAULT ${MILLISECONDS},
    PRIMARY KEY (tenant_id, id),
    UNIQUE (tenant_id, name)
  );
  CREATE TABLE maket.structured_workspace_items (
    ${TENANT},
    workspace_id  ${KEY},
    id            ${KEY},
    sequence      bigint NOT NULL,
    collection_id ${KEY},
    binding_id    text NOT NULL,
    document_id   ${KEY},
    document_name ${KEY},
    data          json,
    revision      bigint NOT NULL CHECK (revision > 0),
    created_at    timestamptz NOT NULL DEFAULT ${SECONDS},
    query_index   jsonb NOT NULL DEFAULT '{}',
    PRIMARY KEY (tenant_id, workspace_id, id),
    UNIQUE (tenant_id, document_id),
    UNIQUE (tenant_id, workspace_id, collection_id, sequence),
    UNIQUE (tenant_id, workspace_id, document_name),
    FOREIGN KEY (tenant_id, workspace_id) REFERENCES maket.structured_workspaces (tenant_id, id)
      ON DELETE CASCADE
  );
  CREATE INDEX structured_workspace_items_document_name_idx
    ON maket.structured_workspace_items (tenant_id, document_name);
  CREATE TABLE maket.structured_workspace_sequences (
    ${TENANT},
    workspace_id  ${KEY},
    collection_id ${KEY},
    last          bigint NOT NULL,
    PRIMARY KEY (tenant_id, workspace_id, collection_id),
    FOREIGN KEY (tenant_id, workspace_id) REFERENCES maket.structured_workspaces (tenant_id, id)
      ON DELETE CASCADE
  );
  CREATE TABLE maket.annotations (
    ${TENANT},
    id          ${KEY},
    document_id text COLLATE "C",
    page_index  double precision,
    element_id  text,
    type        text NOT NULL,
    text        text,
    file        text,
    position    text,
    ts          double precision NOT NULL,
    edited_at   double precision,
    created_at  timestamptz NOT NULL DEFAULT ${SECONDS},
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, document_id) REFERENCES maket.documents (tenant_id, id)
      ON DELETE CASCADE
  );
  ${TENANT_TABLES.map(
		(table) => `
  ALTER TABLE maket.${table} ENABLE ROW LEVEL SECURITY;
  ALTER TABLE maket.${table} FORCE ROW LEVEL SECURITY;
  CREATE POLICY ${table}_tenant ON maket.${table}
    USING (tenant_id = current_setting('maket.tenant_id', true))
    WITH CHECK (tenant_id = current_setting('maket.tenant_id', true));`,
	).join("")}
`;

interface PostgresMigration {
	version: number;
	sql: string;
}

const MIGRATIONS: readonly PostgresMigration[] = [
	{ version: 1, sql: VERSION_1 },
];

export interface PostgresStoreSchemaOptions {
	/** The role the Store's queries run as; it receives only the privileges
	 * the Store needs. */
	applicationRole: string;
}

/**
 * Bring the `maket` schema to the version of this package, all or nothing,
 * as the role that owns it. Refuses a newer or incomplete schema.
 */
// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
// A migration drives its database connection step by step.
export async function migratePostgresStore(
	pool: Pool,
	options: PostgresStoreSchemaOptions,
): Promise<void> {
	const client = await pool.connect();
	try {
		await client.query("BEGIN");
		await client.query(
			"SELECT pg_advisory_xact_lock(hashtext('maket.schema'))",
		);
		const version = await readVersion(client);
		if (version > POSTGRES_SCHEMA_VERSION)
			throw new Error(
				`PostgreSQL schema v${version} is newer than supported v${POSTGRES_SCHEMA_VERSION}. Refusing to downgrade it.`,
			);
		for (const migration of MIGRATIONS) {
			if (migration.version <= version) continue;
			await client.query(migration.sql);
			await client.query("UPDATE maket.schema_version SET version = $1", [
				migration.version,
			]);
		}
		await assertTables(client);
		await grantApplicationRole(client, options.applicationRole);
		await client.query("COMMIT");
	} catch (error) {
		await client.query("ROLLBACK");
		throw error;
	} finally {
		client.release();
	}
}

async function readVersion(client: PoolClient): Promise<number> {
	await client.query("CREATE SCHEMA IF NOT EXISTS maket");
	await client.query(`
    CREATE TABLE IF NOT EXISTS maket.schema_version (
      singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
      version   integer NOT NULL
    )
  `);
	await client.query(
		"INSERT INTO maket.schema_version (version) VALUES (0) ON CONFLICT (singleton) DO NOTHING",
	);
	const { rows } = await client.query<{ version: number }>(
		"SELECT version FROM maket.schema_version",
	);
	return rows[0]?.version ?? 0;
}

async function assertTables(client: PoolClient): Promise<void> {
	const { rows } = await client.query<{ tablename: string }>(
		"SELECT tablename FROM pg_tables WHERE schemaname = 'maket'",
	);
	const present = new Set(rows.map((row) => row.tablename));
	const missing = TENANT_TABLES.filter((table) => !present.has(table));
	if (missing.length > 0)
		throw new Error(
			`PostgreSQL schema is incomplete; missing table(s): ${missing.join(", ")}.`,
		);
}

async function grantApplicationRole(
	client: PoolClient,
	role: string,
): Promise<void> {
	const quoted = `"${role.replaceAll('"', '""')}"`;
	await client.query(`GRANT USAGE ON SCHEMA maket TO ${quoted}`);
	await client.query(`GRANT SELECT ON maket.schema_version TO ${quoted}`);
	await client.query(
		`GRANT SELECT, INSERT, UPDATE, DELETE ON ${TENANT_TABLES.map((table) => `maket.${table}`).join(", ")} TO ${quoted}`,
	);
}
