import { expect } from "vitest";
import { makeDoc } from "../fixtures.js";
import { type ContractCase, realWait, signal } from "../subject.js";

export const transactionCases: ContractCase[] = [
	{
		name: "shows nothing of a failed transaction to another call and keeps that call's write",
		covers: ["transaction"],
		async run(subject) {
			const { store } = subject;
			const other = await subject.peer();
			const opened = signal();
			const seen: Array<string | null> = [];
			const outside = (async () => {
				await opened.fired;
				seen.push((await other.loadOne("inside"))?.name ?? null);
				await other.saveDoc(makeDoc("outside"));
			})();
			await expect(
				store.transaction(async () => {
					await store.saveDoc(makeDoc("inside"));
					opened.fire();
					await realWait();
					throw new Error("abandoned");
				}),
			).rejects.toThrow("abandoned");
			await outside;
			expect(seen).toEqual([null]);
			expect(await store.loadOne("inside")).toBeNull();
			expect((await store.loadOne("outside"))?.name).toBe("outside");
		},
	},
	{
		name: "shows the writes of a transaction to another call all together or not at all",
		covers: ["transaction"],
		async run(subject) {
			const { store } = subject;
			const other = await subject.peer();
			const opened = signal();
			const seen: string[][] = [];
			const outside = (async () => {
				await opened.fired;
				seen.push(
					(await other.loadAll())
						.map((doc) => doc.name)
						.filter((name) => name !== "outside")
						.sort(),
				);
				await other.saveDoc(makeDoc("outside"));
			})();
			const result = await store.transaction(async () => {
				await store.saveDoc(makeDoc("first"));
				await store.saveDoc(makeDoc("second"));
				opened.fire();
				await realWait();
				return "committed";
			});
			await outside;
			expect(result).toBe("committed");
			expect([[], ["first", "second"]]).toContainEqual(seen[0]);
			expect((await store.loadOne("first"))?.name).toBe("first");
			expect((await store.loadOne("second"))?.name).toBe("second");
			expect((await store.loadOne("outside"))?.name).toBe("outside");
		},
	},
	{
		name: "keeps a second transaction out of a failing transaction crossing it",
		covers: ["transaction"],
		async run(subject) {
			const { store } = subject;
			const other = await subject.peer();
			const opened = signal();
			const seen: Array<string | null> = [];
			const first = store.transaction(async () => {
				await store.saveDoc(makeDoc("first"));
				opened.fire();
				await realWait();
				throw new Error("first abandoned");
			});
			const second = (async () => {
				await opened.fired;
				return await other.transaction(async () => {
					seen.push((await other.loadOne("first"))?.name ?? null);
					await other.saveDoc(makeDoc("second"));
					return "second committed";
				});
			})();
			const [firstOutcome, secondOutcome] = await Promise.allSettled([
				first,
				second,
			]);
			expect(firstOutcome).toMatchObject({
				status: "rejected",
				reason: expect.objectContaining({ message: "first abandoned" }),
			});
			expect(secondOutcome).toEqual({
				status: "fulfilled",
				value: "second committed",
			});
			expect(seen).toEqual([null]);
			expect(await store.loadOne("first")).toBeNull();
			expect((await store.loadOne("second"))?.name).toBe("second");
		},
	},
	{
		name: "treats a call left behind by a finished transaction as an outside call",
		covers: ["transaction"],
		async run({ store }) {
			const late = signal();
			let leftBehind: Promise<void> | undefined;
			await store.transaction(async () => {
				leftBehind = (async () => {
					await late.fired;
					await store.saveDoc(makeDoc("late"));
				})();
			});
			await expect(
				store.transaction(async () => {
					late.fire();
					await realWait();
					throw new Error("second abandoned");
				}),
			).rejects.toThrow("second abandoned");
			await leftBehind;
			expect((await store.loadOne("late"))?.name).toBe("late");
		},
	},
	{
		name: "rolls back a nested transaction alone when its failure is caught",
		covers: ["transaction"],
		async run({ store }) {
			const result = await store.transaction(async () => {
				await store.saveDoc(makeDoc("outer"));
				await expect(
					store.transaction(async () => {
						await store.saveDoc(makeDoc("inner"));
						throw new Error("inner abandoned");
					}),
				).rejects.toThrow("inner abandoned");
				return await store.loadOne("inner");
			});
			expect(result).toBeNull();
			expect((await store.loadOne("outer"))?.name).toBe("outer");
			expect(await store.loadOne("inner")).toBeNull();
		},
	},
	{
		name: "rolls back every call of a failed transaction that ran its calls together and keeps the outside calls",
		covers: ["transaction", "saveDoc"],
		async run({ store }) {
			const circular: Record<string, unknown> = {};
			circular.self = circular;
			const opened = signal();
			const outside = (async () => {
				await opened.fired;
				await store.saveDoc(makeDoc("outside"));
			})();
			const failed = await store
				.transaction(async () => {
					opened.fire();
					await Promise.all([
						store.saveDoc(makeDoc("a")),
						store.saveDoc(makeDoc("broken", { meta: circular as never })),
						store.saveDoc(makeDoc("c")),
						store.saveDoc(makeDoc("c2")),
					]);
				})
				.then(
					() => false,
					() => true,
				);
			const after = await Promise.all([
				store.saveDoc(makeDoc("after")),
				store.loadAll(),
				store.loadAll(),
			]);
			await outside;
			expect(failed).toBe(true);
			expect(after[1].map((doc) => doc.name)).not.toContain("c");
			expect((await store.loadAll()).map((doc) => doc.name).sort()).toEqual([
				"after",
				"outside",
			]);
		},
	},
	{
		name: "answers the value of a committed transaction and runs its calls together",
		covers: ["transaction", "saveDoc"],
		async run({ store }) {
			const names = await store.transaction(async () => {
				await Promise.all(
					["a", "b", "c"].map((name) => store.saveDoc(makeDoc(name))),
				);
				return (await store.loadAll()).map((doc) => doc.name).sort();
			});
			expect(names).toEqual(["a", "b", "c"]);
		},
	},
];
