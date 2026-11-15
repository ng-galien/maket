import {
	crossingTimeoutMs,
	defineStoreContractSuite,
} from "@maket/store-contract-suite";
import { createSQLiteStore } from "./sqlite-store.js";

/**
 * A SQLite Store has one connection: its peers are the Store itself, and a
 * call issued while a transaction holds the connection lock is queued on that
 * lock before the issuing code resumes, so an issued call is a held call.
 */
defineStoreContractSuite({
	name: "SQLite",
	async create() {
		const store = createSQLiteStore(":memory:");
		return {
			store,
			peer: async () => store,
			async waitUntilHeld(holder, waiter, issued) {
				if (holder !== waiter)
					throw new Error("A SQLite peer is the Store itself.");
				const deadline = Date.now() + crossingTimeoutMs;
				while (!issued()) {
					if (Date.now() > deadline)
						throw new Error("The crossed call was not observed held in time.");
					await new Promise((resolve) => setImmediate(resolve));
				}
			},
			dispose: () => store.close(),
		};
	},
});
