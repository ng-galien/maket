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
	try {
		await client.query(
			`CREATE ROLE ${roles.owner} LOGIN NOSUPERUSER NOBYPASSRLS`,
		);
		await client.query(
			`CREATE ROLE ${roles.application} LOGIN NOSUPERUSER NOBYPASSRLS`,
		);
		await client.query(`CREATE ROLE ${roles.superuser} LOGIN SUPERUSER`);
		await client.query(
			`CREATE ROLE ${roles.bypass} LOGIN NOSUPERUSER BYPASSRLS`,
		);
		await client.query(
			`CREATE ROLE ${roles.member} LOGIN NOSUPERUSER IN ROLE ${roles.owner}`,
		);
		await client.query(
			`CREATE DATABASE ${database.database} OWNER ${roles.owner}`,
		);
	} finally {
		await client.end();
	}
}
