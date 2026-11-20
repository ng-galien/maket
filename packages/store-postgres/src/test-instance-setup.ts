import pg from "pg";
import { testDatabase } from "./test-database.js";

/**
 * Vitest global setup of the PostgreSQL tests: on the throwaway instance,
 * create the roles the tests connect as and the database the owner role owns.
 */
// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
// The global test setup drives the throwaway instance connection.
export default async function setup(): Promise<void> {
	const database = testDatabase();
	const { roles } = database;
	const client = new pg.Client({
		host: database.directory,
		port: database.port,
		user: roles.bootstrap,
		database: "postgres",
	});
	await client.connect();
	const create = async (role: string, options: string) => {
		const { rowCount } = await client.query(
			"SELECT 1 FROM pg_roles WHERE rolname = $1",
			[role],
		);
		if (!rowCount) await client.query(`CREATE ROLE ${role} ${options}`);
	};
	try {
		await create(roles.owner, "LOGIN NOSUPERUSER NOBYPASSRLS");
		await create(roles.application, "LOGIN NOSUPERUSER NOBYPASSRLS");
		await create(roles.superuser, "LOGIN SUPERUSER");
		await create(roles.bypass, "LOGIN NOSUPERUSER BYPASSRLS");
		await create(roles.member, `LOGIN NOSUPERUSER IN ROLE ${roles.owner}`);
		await client.query(
			`CREATE DATABASE ${database.database} OWNER ${roles.owner}`,
		);
	} finally {
		await client.end();
	}
}
