import type { Store } from "@maket/store";
import { describe, expect, it } from "vitest";
import { annotationCases } from "./cases/annotations.js";
import { assetCases } from "./cases/assets.js";
import { charteCases } from "./cases/chartes.js";
import { collectionCases } from "./cases/collections.js";
import { crossingCases } from "./cases/crossings.js";
import { cursorCases } from "./cases/cursors.js";
import { documentReferenceCases } from "./cases/document-references.js";
import { documentStateCases } from "./cases/document-states.js";
import { documentCases } from "./cases/documents.js";
import { itemQueryCases } from "./cases/item-query.js";
import { itemCases } from "./cases/items.js";
import { transactionCases } from "./cases/transactions.js";
import { workspaceCases } from "./cases/workspaces.js";
import type { ContractCase, StoreContractFactory } from "./subject.js";

const caseGroups: ReadonlyArray<ContractCase[]> = [
	documentCases,
	documentReferenceCases,
	charteCases,
	collectionCases,
	cursorCases,
	assetCases,
	annotationCases,
	documentStateCases,
	workspaceCases,
	itemCases,
	itemQueryCases,
	transactionCases,
	crossingCases,
];

/** Every case of the contract, in declaration order. */
export const storeContractCases: readonly ContractCase[] = caseGroups.flat();

/** Methods of the Store the cases exercise. */
export function coveredStoreMethods(): Set<string> {
	return new Set(storeContractCases.flatMap((entry) => entry.covers));
}

/**
 * Declare the Store contract suite for one adapter: every case, unconditionally,
 * then a check that each one ran and that each method of the Store is covered.
 */
export function defineStoreContractSuite(factory: StoreContractFactory): void {
	describe(`Store contract on ${factory.name}`, () => {
		let ran = 0;
		for (const entry of storeContractCases) {
			it(entry.name, async () => {
				ran += 1;
				const subject = await factory.create();
				try {
					await entry.run(subject);
				} finally {
					await subject.dispose();
				}
			});
		}
		it("covers every method of the Store", async () => {
			ran += 1;
			const subject = await factory.create();
			try {
				expect(
					storeMethods(subject.store).filter(
						(method) => !coveredStoreMethods().has(method),
					),
				).toEqual([]);
			} finally {
				await subject.dispose();
			}
		});
		it("ran every case of the contract before this one", () => {
			expect(ran).toBe(storeContractCases.length + 1);
		});
	});
}

function storeMethods(store: Store): string[] {
	return Object.keys(store).filter(
		(key) =>
			typeof (store as unknown as Record<string, unknown>)[key] === "function",
	);
}
