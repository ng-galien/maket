import { createDocument, type Document, type Store } from "@maket/store";
import { createSQLiteStore } from "@maket/store-sqlite";
import { describe, expect, it, vi } from "vitest";
import { createDocuments, type Documents } from "./documents.js";

function pagedDoc(name: string, pages = 3): Document {
	return createDocument({
		name,
		canvas: {
			format: "A4",
			orientation: "portrait",
			w: 210,
			h: 297,
			bg: "#fff",
		},
		pages: Array.from({ length: pages }, (_, index) => ({
			id: `${name}-${index + 1}`,
			name: `Page ${index + 1}`,
			elements: [],
			html: `<p>${name} ${index + 1}</p>`,
		})),
	});
}

function bounded(store: Store, size: number): Documents {
	return createDocuments({ store, config: { DOCUMENT_CACHE_SIZE: size } });
}

/** A promise and the function that settles it. */
function gate() {
	let open: () => void = () => {};
	const opened = new Promise<void>((resolve) => {
		open = resolve;
	});
	return { opened, open };
}

/** Fail when `work` has not ended within `ms` milliseconds. */
async function within<T>(work: Promise<T>, ms = 5000): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			work,
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => reject(new Error("waited too long")), ms);
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
}

const pause = (ms: number) =>
	new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Whether `lookup` answers at once, from memory, or waits. */
async function answersAtOnce(lookup: Promise<unknown>): Promise<boolean> {
	return await Promise.race([
		lookup.then(() => true),
		pause(30).then(() => false),
	]);
}

/** A deterministic sequence of numbers in [0, 1). */
function seeded(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state * 1664525 + 1013904223) >>> 0;
		return state / 2 ** 32;
	};
}

/** The tokens `[n]` a note carries. */
function tokens(note: unknown): Set<string> {
	return new Set(String(note ?? "").match(/\[[^\]]+\]/g) ?? []);
}

/** A Store whose calls wait a random short time, and whose saves fail once
 * in `failEvery` calls when `failEvery` is set. */
function slowStore(random: () => number, failEvery = 0) {
	const store = createSQLiteStore(":memory:");
	let saves = 0;
	for (const method of [
		"saveDoc",
		"loadById",
		"loadOne",
		"loadDocumentReferences",
		"setDocumentPin",
		"setDocumentActivePage",
	] as const) {
		const original = (store[method] as (...args: unknown[]) => unknown).bind(
			store,
		);
		vi.spyOn(store, method).mockImplementation((async (...args: unknown[]) => {
			await pause(Math.floor(random() * (method === "loadById" ? 8 : 3)));
			if (method === "saveDoc" && failEvery > 0) {
				saves += 1;
				if (saves % failEvery === 0) throw new Error("save failed");
			}
			return await original(...args);
		}) as never);
	}
	return store;
}

describe("documents service — release under concurrent use", () => {
	it("keeps in memory, beyond the bound, a document whose queue has a task", async () => {
		const store = createSQLiteStore(":memory:");
		for (const name of ["A", "B", "C"]) await store.saveDoc(pagedDoc(name));
		const docs = bounded(store, 1);
		const a = await docs.resolveOrLoad("A");
		if (!a) throw new Error("A is stored");
		const saving = gate();
		const saveDoc = store.saveDoc.bind(store);
		vi.spyOn(store, "saveDoc").mockImplementationOnce(async (document) => {
			await saving.opened;
			await saveDoc(document);
		});
		const queued = docs.change("A", (document) => {
			document.meta.teamNotes = "queued";
		});
		await pause(10);
		await docs.resolveOrLoad("B");
		await docs.resolveOrLoad("C");
		expect(await answersAtOnce(docs.resolveById(a.id))).toBe(true);
		saving.open();
		await queued;
		await docs.resolveOrLoad("B");
		expect(await answersAtOnce(docs.resolveById(a.id))).toBe(true);
		await store.close();
	});

	it("caches no copy read before a modification that ran while the read was under way", async () => {
		const store = createSQLiteStore(":memory:");
		for (const name of ["A", "B"]) await store.saveDoc(pagedDoc(name));
		const docs = bounded(store, 1);
		const reading = gate();
		const loadById = store.loadById.bind(store);
		let first = true;
		vi.spyOn(store, "loadById").mockImplementation(async (id) => {
			const found = await loadById(id);
			if (first && found?.name === "A") {
				first = false;
				await reading.opened;
			}
			return found;
		});
		const read = docs.resolveOrLoad("A");
		await pause(10);
		const written = docs.change("A", (document) => {
			document.meta.teamNotes = "[written]";
		});
		await pause(10);
		const other = docs.resolveOrLoad("B");
		await pause(10);
		reading.open();
		await within(Promise.all([read, written, other]));
		await docs.change("A", (document) => {
			document.meta.designNotes = "[next]";
		});
		const stored = await store.loadOne("A");
		expect([stored?.meta.teamNotes, stored?.meta.designNotes]).toEqual([
			"[written]",
			"[next]",
		]);
		await store.close();
	});

	for (const [bound, seed] of [
		[1, 1],
		[1, 7],
		[2, 42],
		[2, 99],
		[3, 2024],
	] as const) {
		it(`loses no modification and lends no stale copy under mixed concurrent use (bound ${bound}, seed ${seed})`, async () => {
			const random = seeded(seed);
			const store = slowStore(random);
			const names = ["A", "B", "C", "D", "E"];
			for (const name of names) await store.saveDoc(pagedDoc(name));
			const docs = bounded(store, bound);
			const expected = new Map(names.map((name) => [name, new Set<string>()]));
			const stale: string[] = [];
			const work: Promise<unknown>[] = [];
			const pick = () => names[Math.floor(random() * names.length)] ?? "A";
			for (let index = 0; index < 160; index++) {
				const name = pick();
				const token = `[${index}]`;
				const choice = random();
				if (choice < 0.35) {
					work.push(
						docs
							.change(name, (document) => {
								document.meta.teamNotes = `${document.meta.teamNotes ?? ""}${token}`;
							})
							.then((outcome) => {
								if (outcome.ok) expected.get(name)?.add(token);
							}),
					);
				} else if (choice < 0.45) {
					work.push(
						(async () => {
							const held = await docs.resolveOrLoad(name);
							if (!held) return;
							await pause(Math.floor(random() * 4));
							const outcome = await docs.change(held, (document) => {
								document.meta.teamNotes = `${document.meta.teamNotes ?? ""}${token}`;
							});
							if (outcome.ok) expected.get(name)?.add(token);
						})(),
					);
				} else if (choice < 0.65) {
					work.push(
						docs.hold(name, async (document) => {
							if (!document) return;
							await pause(3 + Math.floor(random() * 6));
							const stored = await store.loadOne(name);
							const held = tokens(document.meta.teamNotes);
							for (const seen of tokens(stored?.meta.teamNotes))
								if (!held.has(seen)) stale.push(`${name} held without ${seen}`);
						}),
					);
				} else if (choice < 0.75) {
					work.push(docs.resolveOrLoad(name));
				} else if (choice < 0.82) {
					work.push(random() < 0.5 ? docs.pin(name) : docs.unpin(name));
				} else if (choice < 0.9) {
					work.push(docs.focus(name, Math.floor(random() * 3)));
				} else {
					const other = pick();
					work.push(
						docs.exclusive(async () => {
							await docs.resolveOrLoad(other);
							const outcome = await docs.change(name, (document) => {
								document.meta.teamNotes = `${document.meta.teamNotes ?? ""}${token}`;
							});
							if (outcome.ok) expected.get(name)?.add(token);
						}),
					);
				}
				if (random() < 0.2) await pause(Math.floor(random() * 3));
			}
			await within(Promise.all(work));
			expect(stale).toEqual([]);
			for (const name of names) {
				const stored = await store.loadOne(name);
				expect(tokens(stored?.meta.teamNotes)).toEqual(expected.get(name));
				const current = await docs.resolveOrLoad(name);
				expect(current?.meta.teamNotes).toBe(stored?.meta.teamNotes);
				expect(current?.pinnedAt ?? null).toBe(stored?.pinnedAt ?? null);
				expect(current?.activePage).toBe(stored?.activePage);
			}
			await store.close();
		});
	}

	it("loses no successful modification when some saves fail while the memory releases the document", async () => {
		const random = seeded(5);
		const store = slowStore(random, 4);
		const names = ["A", "B", "C"];
		const plain = createSQLiteStore(":memory:");
		for (const name of names) await plain.saveDoc(pagedDoc(name));
		for (const name of names) {
			const stored = await plain.loadOne(name);
			if (stored) await store.saveDocs([stored]);
		}
		await plain.close();
		const docs = bounded(store, 1);
		const expected = new Map(names.map((name) => [name, new Set<string>()]));
		const work: Promise<unknown>[] = [];
		for (let index = 0; index < 60; index++) {
			const name = names[index % names.length] ?? "A";
			const token = `[${index}]`;
			work.push(
				docs
					.change(name, (document) => {
						document.meta.teamNotes = `${document.meta.teamNotes ?? ""}${token}`;
					})
					.then(
						(outcome) => {
							if (outcome.ok) expected.get(name)?.add(token);
						},
						() => undefined,
					),
			);
			work.push(docs.resolveOrLoad(names[(index + 1) % names.length] ?? "B"));
		}
		await within(Promise.all(work));
		for (const name of names) {
			const stored = await store.loadOne(name);
			expect(tokens(stored?.meta.teamNotes)).toEqual(expected.get(name));
			expect((await docs.resolveOrLoad(name))?.meta.teamNotes).toBe(
				stored?.meta.teamNotes,
			);
		}
		await store.close();
	});

	it("ends a hold that opens an exclusive operation, and an exclusive operation that holds and modifies a document absent from memory", async () => {
		const store = createSQLiteStore(":memory:");
		for (const name of ["A", "B", "C"]) await store.saveDoc(pagedDoc(name));
		const docs = bounded(store, 1);
		await docs.resolveOrLoad("C");
		const fromHold = docs.hold("A", async (document) => {
			await docs.exclusive(async () => {
				await docs.change("A", (current) => {
					current.meta.teamNotes = "[exclusive from hold]";
				});
			});
			return document?.meta.teamNotes;
		});
		expect(await within(fromHold)).toBe("[exclusive from hold]");
		await docs.resolveOrLoad("C");
		const fromExclusive = docs.exclusive(
			async () =>
				await docs.hold("B", async (document) => {
					await docs.change("B", (current) => {
						current.meta.teamNotes = "[hold in exclusive]";
					});
					return document?.meta.teamNotes;
				}),
		);
		expect(await within(fromExclusive)).toBe("[hold in exclusive]");
		const holdChange = docs.hold("A", async () => {
			await docs.change("A", (current) => {
				current.meta.designNotes = "[change in hold]";
			});
			return await docs.resolveOrLoad("A");
		});
		expect((await within(holdChange))?.meta.designNotes).toBe(
			"[change in hold]",
		);
		expect((await store.loadOne("A"))?.meta.designNotes).toBe(
			"[change in hold]",
		);
		await store.close();
	});

	it("follows a rename queued with modifications of a document absent from memory", async () => {
		const store = createSQLiteStore(":memory:");
		for (const name of ["A", "B"]) await store.saveDoc(pagedDoc(name));
		const docs = bounded(store, 1);
		await docs.resolveOrLoad("B");
		const work = [
			docs.change("A", (document) => {
				document.meta.teamNotes = "[before]";
			}),
			docs.rename("A", "A2"),
			docs.change("A", (document) => {
				document.meta.designNotes = "[after]";
			}),
			docs.resolveOrLoad("B"),
		];
		await within(Promise.all(work));
		const stored = await store.loadOne("A2");
		expect([stored?.meta.teamNotes, stored?.meta.designNotes]).toEqual([
			"[before]",
			"[after]",
		]);
		expect(await store.loadOne("A")).toBeNull();
		expect((await docs.resolveOrLoad("A2"))?.meta.designNotes).toBe("[after]");
		await store.close();
	});
});
