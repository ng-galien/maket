import crypto from "node:crypto";
import type { Store } from "@maket/store";
import {
	crossingTimeoutMs,
	type StoreContractFactory,
	type StoreSubject,
} from "@maket/store-contract-suite";
import type pg from "pg";
import { createPostgresStore } from "./postgres-store.js";
import { migratedSchema, newTenant, testPool } from "./test-database.js";

/** Whether a connection named `waiter` waits on a lock a connection named
 * `holder` holds. */
async function isHeld(
	observer: pg.Pool,
	waiter: string,
	holder: string,
): Promise<boolean> {
	const { rows } = await observer.query<{ held: boolean }>(
		`SELECT EXISTS (
       SELECT 1 FROM pg_stat_activity AS waiting, pg_stat_activity AS holding
       WHERE waiting.application_name = $1 AND holding.application_name = $2
         AND holding.pid = ANY (pg_blocking_pids(waiting.pid))
     ) AS held`,
		[waiter, holder],
	);
	return rows[0]?.held === true;
}

/**
 * The contract factory on PostgreSQL: each case has its own tenant, each peer
 * its own pool, named so that the observer connection sees which connection
 * waits on which.
 */
export function postgresContractFactory(): StoreContractFactory {
	return {
		name: "PostgreSQL",
		async create(): Promise<StoreSubject> {
			await migratedSchema();
			const tenantId = newTenant();
			const caseName = crypto.randomUUID().slice(0, 8);
			const pools: pg.Pool[] = [];
			const stores: Store[] = [];
			const names = new Map<Store, string>();
			const observer = testPool("bootstrap", `maket-observer-${caseName}`);
			const open = async () => {
				const name = `maket-${caseName}-${stores.length}`;
				const pool = testPool("application", name);
				pools.push(pool);
				const store = await createPostgresStore({ pool, tenantId });
				stores.push(store);
				names.set(store, name);
				return store;
			};
			const store = await open();
			return {
				store,
				peer: open,
				async waitUntilHeld(holder, waiter, issued) {
					const [holderName, waiterName] = [
						names.get(holder),
						names.get(waiter),
					];
					if (!holderName || !waiterName || holder === waiter)
						throw new Error("A PostgreSQL peer is another Store of the case.");
					const deadline = Date.now() + crossingTimeoutMs;
					while (
						!(issued() && (await isHeld(observer, waiterName, holderName)))
					) {
						if (Date.now() > deadline)
							throw new Error(
								"The crossed call was not observed held in time.",
							);
						await new Promise((resolve) => setTimeout(resolve, 10));
					}
				},
				async dispose() {
					for (const opened of stores) await opened.close();
					await Promise.all([...pools, observer].map((pool) => pool.end()));
				},
			};
		},
	};
}
