import { installPostgresStore } from "@maket/store-postgres";
import { SERVER_DATABASE, testInstance } from "./postgres.js";

/** Vitest global setup of the server PostgreSQL tests: the roles and the
 * server test database, its schema installed by the owner role. */
export default async function setup(): Promise<void> {
	const { directory, port, roles } = testInstance();
	await installPostgresStore({
		host: directory,
		port,
		bootstrapRole: roles.bootstrap,
		ownerRole: roles.owner,
		applicationRole: roles.application,
		database: SERVER_DATABASE,
	});
}
