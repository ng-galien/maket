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
	it("creates a usable store against :memory:", async () => {
		const store = createSQLiteStore(":memory:");
		expect(await store.isEmpty()).toBe(true);
		await store.close();
	});

	it("round-trips a document (save → loadOne)", async () => {
		const store = createSQLiteStore(":memory:");
		const d = makeDoc("poster");
		await store.saveDoc(d);

		const loaded = await store.loadOne("poster");
		expect(loaded).not.toBeNull();
		expect(loaded?.name).toBe("poster");
		expect(loaded?.canvas.format).toBe("A4");
		await store.close();
	});

	it("advances the document render timestamp across back-to-back saves", async () => {
		const store = createSQLiteStore(":memory:");
		const doc = makeDoc("rapid-updates");
		await store.saveDoc(doc);
		const first = (await store.listTimestamps()).get(doc.name);

		doc.canvas = {
			...doc.canvas,
			format: "A3",
			orientation: "landscape",
			w: 420,
			h: 297,
		};
		await store.saveDoc(doc);
		const second = (await store.listTimestamps()).get(doc.name);

		expect(first).toBeTruthy();
		expect(second).toBeTruthy();
		expect(second).not.toBe(first);
		expect(second && first && second > first).toBe(true);
		await store.close();
	});

	it("preserves page ids across save and load", async () => {
		const store = createSQLiteStore(":memory:");
		const d = createDocument({
			...makeDoc("pages"),
			pages: [
				{ id: "page-a", name: "A", elements: [], html: "<p>A</p>" },
				{ id: "page-b", name: "B", elements: [], html: "<p>B</p>" },
			],
		});
		await store.saveDoc(d);

		const loaded = await store.loadOne("pages");
		expect(loaded?.pages.map((p) => p.id)).toEqual(["page-a", "page-b"]);
		await store.close();
	});

	it("preserves page collection references across save and load", async () => {
		const store = createSQLiteStore(":memory:");
		const d = createDocument({
			...makeDoc("bound"),
			pages: [
				{
					id: "page-a",
					name: "A",
					elements: [],
					html: "<p>{{ client_name }}</p>",
					collection: { name: "clients" },
				},
			],
		});
		await store.saveDoc(d);

		const loaded = await store.loadOne("bound");
		expect(loaded?.pages[0]?.collection).toEqual({ name: "clients" });
		await store.close();
	});

	it("loadAll returns every saved document", async () => {
		const store = createSQLiteStore(":memory:");
		await store.saveDocs([makeDoc("a"), makeDoc("b"), makeDoc("c")]);

		const all = await store.loadAll();
		expect(all.map((d) => d.name).sort()).toEqual(["a", "b", "c"]);
		await store.close();
	});

	it("loadById resolves by document UUID", async () => {
		const store = createSQLiteStore(":memory:");
		const d = makeDoc("byId");
		await store.saveDoc(d);

		const loaded = await store.loadById(d.id);
		expect(loaded?.name).toBe("byId");
		await store.close();
	});

	it("deleteDoc removes a document", async () => {
		const store = createSQLiteStore(":memory:");
		await store.saveDoc(makeDoc("gone"));
		await store.deleteDoc("gone");
		expect(await store.loadOne("gone")).toBeNull();
		await store.close();
	});

	it("saves and loads chartes", async () => {
		const store = createSQLiteStore(":memory:");
		await store.saveCharte({
			name: "brand",
			description: "Primary",
			tokens: { color: { primary: "#ff0" } },
		});

		const all = await store.loadAllChartes();
		expect(all).toHaveLength(1);
		expect(all[0]?.name).toBe("brand");

		const one = await store.loadCharte("brand");
		expect(one?.tokens.color?.primary).toBe("#ff0");
		await store.close();
	});

	it("deleteCharte returns true when a charte existed", async () => {
		const store = createSQLiteStore(":memory:");
		await store.saveCharte({ name: "x", tokens: {} });
		expect(await store.deleteCharte("x")).toBe(true);
		expect(await store.deleteCharte("x")).toBe(false);
		await store.close();
	});

	it("saves and loads collections with JSON schema and typed rows", async () => {
		const store = createSQLiteStore(":memory:");
		await store.saveCollection({
			name: "clients",
			description: "Client data",
			schema: {
				type: "object",
				properties: {
					client_name: { type: "string" },
					budget: { type: "number" },
					active: { type: "boolean" },
				},
				required: ["client_name", "budget", "active"],
				additionalProperties: false,
			},
			members: [
				{
					id: "member-1",
					position: 0,
					data: { client_name: "Acme", budget: 1200.5, active: true },
				},
			],
		});

		const loaded = await store.loadCollection("clients");
		expect(loaded?.schema).toEqual({
			type: "object",
			properties: {
				client_name: { type: "string" },
				budget: { type: "number" },
				active: { type: "boolean" },
			},
			required: ["client_name", "budget", "active"],
			additionalProperties: false,
		});
		expect(loaded?.members).toEqual([
			{
				id: "member-1",
				position: 0,
				data: { client_name: "Acme", budget: 1200.5, active: true },
			},
		]);
		await store.close();
	});

	it("rejects collection members that do not match the schema", async () => {
		const store = createSQLiteStore(":memory:");
		await expect(
			store.saveCollection({
				name: "clients",
				schema: {
					type: "object",
					properties: { client_name: { type: "string" } },
					required: ["client_name"],
					additionalProperties: false,
				},
				members: [{ id: "member-1", position: 0, data: { client_name: 42 } }],
			}),
		).rejects.toThrow('Collection member "member-1" does not match schema');
		expect(await store.loadCollection("clients")).toBeNull();
		await store.close();
	});

	it("deleteCollection returns true when a collection existed", async () => {
		const store = createSQLiteStore(":memory:");
		await store.saveCollection({
			name: "clients",
			schema: {
				type: "object",
				properties: { client_name: { type: "string" } },
				required: ["client_name"],
				additionalProperties: false,
			},
			members: [{ id: "member-1", position: 0, data: { client_name: "Acme" } }],
		});
		expect(await store.deleteCollection("clients")).toBe(true);
		expect(await store.deleteCollection("clients")).toBe(false);
		await store.close();
	});

	it("saves and loads assets with tag serialization", async () => {
		const store = createSQLiteStore(":memory:");
		await store.saveAsset({
			filename: "logo.png",
			title: "Logo",
			tags: ["brand", "primary"],
		});
		const a = await store.loadAsset("logo.png");
		expect(a?.title).toBe("Logo");
		expect(a?.tags).toEqual(["brand", "primary"]);
		await store.close();
	});

	it("rolls back every asset in a failed bulk save", async () => {
		const store = createSQLiteStore(":memory:");
		const circularTags: unknown[] = [];
		circularTags.push(circularTags);

		await expect(
			store.saveAssets([
				{ filename: "first.png", category: "Campaigns" },
				{ filename: "invalid.png", tags: circularTags as string[] },
			]),
		).rejects.toThrow();

		expect(await store.loadAsset("first.png")).toBeNull();
		await store.close();
	});

	it("deleteAsset returns true when an asset existed", async () => {
		const store = createSQLiteStore(":memory:");
		await store.saveAsset({ filename: "a.png" });
		expect(await store.deleteAsset("a.png")).toBe(true);
		expect(await store.deleteAsset("a.png")).toBe(false);
		await store.close();
	});

	it("isEmpty becomes false once a doc is saved", async () => {
		const store = createSQLiteStore(":memory:");
		expect(await store.isEmpty()).toBe(true);
		await store.saveDoc(makeDoc("x"));
		expect(await store.isEmpty()).toBe(false);
		await store.close();
	});

	describe("transactions crossed by other calls", () => {
		const realWait = () => new Promise((resolve) => setTimeout(resolve, 5));
		function signal() {
			let fire: () => void = () => {};
			const fired = new Promise<void>((resolve) => {
				fire = resolve;
			});
			return { fire, fired };
		}

		it("holds every other call until a failed transaction rolls back", async () => {
			const store = createSQLiteStore(":memory:");
			const opened = signal();
			const seen: Array<string | null> = [];
			const outside = (async () => {
				await opened.fired;
				seen.push((await store.loadOne("inside"))?.name ?? null);
				await store.saveDoc(makeDoc("outside"));
			})();
			await expect(
				store.transaction(async () => {
					await store.saveDoc(makeDoc("inside"));
					opened.fire();
					await realWait();
					expect(seen).toEqual([]);
					throw new Error("abandoned");
				}),
			).rejects.toThrow("abandoned");
			await outside;
			expect(seen).toEqual([null]);
			expect(await store.loadOne("inside")).toBeNull();
			expect((await store.loadOne("outside"))?.name).toBe("outside");
			await store.close();
		});

		it("holds every other call until a transaction commits", async () => {
			const store = createSQLiteStore(":memory:");
			const opened = signal();
			const seen: Array<string | null> = [];
			const outside = (async () => {
				await opened.fired;
				seen.push((await store.loadOne("inside"))?.name ?? null);
				await store.saveDoc(makeDoc("outside"));
			})();
			const result = await store.transaction(async () => {
				await store.saveDoc(makeDoc("inside"));
				opened.fire();
				await realWait();
				expect(seen).toEqual([]);
				expect(await store.loadOne("outside")).toBeNull();
				return "committed";
			});
			await outside;
			expect(result).toBe("committed");
			expect(seen).toEqual(["inside"]);
			expect((await store.loadOne("inside"))?.name).toBe("inside");
			expect((await store.loadOne("outside"))?.name).toBe("outside");
			await store.close();
		});

		it("keeps a second transaction out of a failing transaction launched with it", async () => {
			const store = createSQLiteStore(":memory:");
			const opened = signal();
			const seen: Array<string | null> = [];
			const first = store.transaction(async () => {
				await store.saveDoc(makeDoc("first"));
				opened.fire();
				await realWait();
				expect(await store.loadOne("second")).toBeNull();
				throw new Error("first abandoned");
			});
			const second = store.transaction(async () => {
				seen.push((await store.loadOne("first"))?.name ?? null);
				await store.saveDoc(makeDoc("second"));
				return "second committed";
			});
			await opened.fired;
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
			await store.close();
		});

		it("treats a call left behind by a finished transaction as an outside call", async () => {
			const store = createSQLiteStore(":memory:");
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
					expect(await store.loadOne("late")).toBeNull();
					throw new Error("second abandoned");
				}),
			).rejects.toThrow("second abandoned");
			await leftBehind;
			expect((await store.loadOne("late"))?.name).toBe("late");
			await store.close();
		});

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
});
