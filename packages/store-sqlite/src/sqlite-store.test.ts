import { createDocument } from "@maket/store";
import { describe, expect, it } from "vitest";
import { createSQLiteStore } from "./sqlite-store.js";

function makeDoc(name: string) {
	return createDocument({
		name,
		canvas: {
			format: "A4",
			orientation: "portrait",
			w: 210,
			h: 297,
			bg: "#fff",
		},
	});
}

describe("SQLiteStore", () => {
	it("completes calls and a transaction in microtasks when no transaction is open", async () => {
		const store = createSQLiteStore(":memory:");
		const order: string[] = [];
		const immediate = new Promise<void>((resolve) =>
			setImmediate(() => {
				order.push("setImmediate");
				resolve();
			}),
		);
		await store.loadOne("absent");
		order.push("read");
		await store.saveDoc(makeDoc("written"));
		order.push("write");
		await store.transaction(async () => {
			await store.saveDoc(makeDoc("in-transaction"));
		});
		order.push("transaction");
		await immediate;
		expect(order).toEqual(["read", "write", "transaction", "setImmediate"]);
		await store.close();
	});
});
