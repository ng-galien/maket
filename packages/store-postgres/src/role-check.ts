import type { Pool } from "pg";
import { POSTGRES_SCHEMA_VERSION } from "./schema.js";

interface RoleFacts {
	role: string;
	superuser: boolean;
	bypass: boolean;
	owner: boolean;
	member: boolean;
}

/**
 * Refuse a connection role that could read past the row-level security of the
 * `maket` tables, then a schema of another version than this package's.
 */
export async function assertApplicationRole(pool: Pool): Promise<void> {
	const facts = await readRoleFacts(pool);
	const refusal = facts.superuser
		? "is a superuser"
		: facts.bypass
			? "bypasses row-level security"
			: facts.owner
				? "owns tables of the maket schema"
				: facts.member
					? "is a member of the role that owns the maket schema"
					: null;
	if (refusal)
		throw new Error(
			`The PostgreSQL role "${facts.role}" ${refusal}; a Store runs as an application role that row-level security applies to.`,
		);
	const version = await readVersion(pool);
	if (version !== POSTGRES_SCHEMA_VERSION)
		throw new Error(
			`The PostgreSQL schema is at version ${version ?? "none"}, this Store needs version ${POSTGRES_SCHEMA_VERSION}; migrate it first.`,
		);
}

async function readRoleFacts(pool: Pool): Promise<RoleFacts> {
	const { rows } = await pool.query<RoleFacts>(`
    SELECT current_user AS role,
      roles.rolsuper AS superuser,
      roles.rolbypassrls AS bypass,
      EXISTS (SELECT 1 FROM pg_tables
        WHERE schemaname = 'maket' AND tableowner = current_user) AS owner,
      EXISTS (SELECT 1 FROM pg_tables
        WHERE schemaname = 'maket' AND pg_has_role(current_user, tableowner, 'MEMBER')) AS member
    FROM pg_roles AS roles WHERE roles.rolname = current_user`);
	const facts = rows[0];
	if (!facts)
		throw new Error("The PostgreSQL role of the connection is unknown.");
	return facts;
}

async function readVersion(pool: Pool): Promise<number | null> {
	const { rows } = await pool.query<{ readable: boolean }>(
		`SELECT has_schema_privilege(current_user, n.oid, 'USAGE')
       AND to_regclass('maket.schema_version') IS NOT NULL AS readable
     FROM pg_namespace n WHERE n.nspname = 'maket'`,
	);
	if (rows[0]?.readable !== true) return null;
	const version = await pool.query<{ version: number }>(
		"SELECT version FROM maket.schema_version",
	);
	return version.rows[0]?.version ?? null;
}
