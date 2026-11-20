import { existsSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";

/** The throwaway instance that scripts/test-postgres.mjs created. */
export interface TestInstance {
	directory: string;
	port: number;
	roles: { bootstrap: string; owner: string; application: string };
}

/** The database the server tests run on, its schema installed. */
export const SERVER_DATABASE = "maket_server_test";

export function testInstance(): TestInstance {
	const raw = process.env.MAKET_TEST_POSTGRES;
	if (!raw)
		throw new Error(
			"The server PostgreSQL tests run on a throwaway instance: npm run test:postgres.",
		);
	const instance = JSON.parse(raw) as TestInstance;
	if (!existsSync(join(instance.directory, `.s.PGSQL.${instance.port}`)))
		throw new Error(
			`No throwaway PostgreSQL socket in ${instance.directory}; refusing any other instance.`,
		);
	return instance;
}

/** A connection string of the application role on `database`. */
export function applicationUrl(
	applicationName: string,
	database = SERVER_DATABASE,
): string {
	const { directory, port, roles } = testInstance();
	const query = new URLSearchParams({
		host: directory,
		port: String(port),
		application_name: applicationName,
	});
	return `postgresql://${roles.application}@/${database}?${query}`;
}

/** A client of the bootstrap superuser, on the maintenance database. */
export async function bootstrapClient(): Promise<pg.Client> {
	const { directory, port, roles } = testInstance();
	const client = new pg.Client({
		host: directory,
		port,
		user: roles.bootstrap,
		database: "postgres",
	});
	await client.connect();
	return client;
}

/** The connections of the instance that carry `applicationName`. */
export async function connectionsOf(applicationName: string): Promise<number> {
	const client = await bootstrapClient();
	try {
		const { rows } = await client.query<{ count: string }>(
			"SELECT count(*) AS count FROM pg_stat_activity WHERE application_name = $1",
			[applicationName],
		);
		return Number(rows[0]?.count ?? 0);
	} finally {
		await client.end();
	}
}
