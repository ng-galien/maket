import type { PoolClient } from "pg";

/**
 * The connection one Store call runs on, inside a transaction where the
 * tenant is set. Every statement receives the tenant as `$1`; the values
 * given to a call follow from `$2`.
 */
export interface Session {
	rows<R>(sql: string, values?: unknown[]): Promise<R[]>;
	row<R>(sql: string, values?: unknown[]): Promise<R | undefined>;
	/** Number of rows the statement changed. */
	run(sql: string, values?: unknown[]): Promise<number>;
	/** A statement that takes no value, such as SET CONSTRAINTS. */
	exec(sql: string): Promise<void>;
}

/** The tenant condition of every query; one component renders it. */
export interface TenantScope {
	tenant: string;
	/** The condition on the tenant of `alias`, or of the queried table. */
	is(alias?: string): string;
}

export function tenantScope(tenant: string): TenantScope {
	return {
		tenant,
		is: (alias) => `${alias ? `${alias}.` : ""}tenant_id = $1`,
	};
}

/** The scope with its condition removed, for the test that proves the
 * database alone keeps tenants apart; it still references `$1`. */
export function unfilteredScope(tenant: string): TenantScope {
	return { tenant, is: () => "($1::text IS NOT NULL)" };
}

export function createSession(client: PoolClient, tenant: string): Session {
	const query = (sql: string, values: unknown[] = []) =>
		client.query(sql, [tenant, ...values]);
	return {
		async rows<R>(sql: string, values?: unknown[]) {
			return (await query(sql, values)).rows as R[];
		},
		async row<R>(sql: string, values?: unknown[]) {
			return (await query(sql, values)).rows[0] as R | undefined;
		},
		async run(sql, values) {
			return (await query(sql, values)).rowCount ?? 0;
		},
		async exec(sql) {
			await client.query(sql);
		},
	};
}

/** A timestamp rendered as SQLite's datetime('now'). */
export function seconds(column: string): string {
	return `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')`;
}

/** A timestamp rendered as SQLite's strftime('%Y-%m-%d %H:%M:%f'). */
export function milliseconds(column: string): string {
	return `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS.MS')`;
}

export const NOW_SECONDS = "date_trunc('second', statement_timestamp())";
export const NOW_MILLISECONDS =
	"date_trunc('milliseconds', statement_timestamp())";

/** Advance a document timestamp past its previous value, as SQLite does. */
export const NEXT_DOCUMENT_UPDATED_AT = `GREATEST(${NOW_MILLISECONDS}, documents.updated_at + interval '1 millisecond')`;
