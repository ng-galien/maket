import type { Store } from "@maket/store";

/** One case's Store, with what it needs to cross calls. */
export interface StoreSubject {
	store: Store;
	/** Another Store over the same data: a Store on another connection, or the
	 * same instance where the adapter has a single connection. */
	peer(): Promise<Store>;
	/**
	 * Resolve once the call of `waiter`, already issued, is held by the open
	 * transaction of `holder`; `issued` turns true right after that call was
	 * made, before any await. Rejects when the hold is not observed in time.
	 */
	waitUntilHeld(
		holder: Store,
		waiter: Store,
		issued: () => boolean,
	): Promise<void>;
	/** Close every Store of the case and release what it holds. */
	dispose(): Promise<void>;
}

export interface StoreContractFactory {
	name: string;
	/** A Store with no data, isolated from every other case. */
	create(): Promise<StoreSubject>;
}

/** A case of the contract: the Store methods it exercises and its run. */
export interface ContractCase {
	name: string;
	covers: string[];
	run(subject: StoreSubject): Promise<void>;
}

/** How long a case waits to observe a crossing before failing. */
export const crossingTimeoutMs = 5000;

export function signal(): { fire: () => void; fired: Promise<void> } {
	let fire: () => void = () => {};
	const fired = new Promise<void>((resolve) => {
		fire = resolve;
	});
	return { fire, fired };
}

export function realWait(milliseconds = 5): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
