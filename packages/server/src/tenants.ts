/**
 * tenants — the libraries a server serves, kept in memory by most recent use.
 *
 * A library is built at its first use and released when more than `bound`
 * libraries are in memory and nothing holds it (no request in progress, no
 * open window, no work started outside a request). A released library is
 * built again at its next use. The implicit library of a server that serves
 * one library is never released.
 */

import type { Activity } from "./services/activity.js";

/** One library in memory. */
export interface LibraryRuntime {
	/** The tenant name, or null for the implicit library. */
	readonly name: string | null;
	readonly activity: Activity;
	/** Release everything the library holds. */
	close(): Promise<void>;
}

/** A library held for one use; `release` ends the hold. */
export interface Lease<R extends LibraryRuntime> {
	runtime: R;
	release(): void;
}

export interface Tenants<R extends LibraryRuntime> {
	/** The library `name` (null: the implicit library), built when absent,
	 * held until the lease is released. A library released by another call
	 * before this one holds it is built again. */
	acquire(name: string | null): Promise<Lease<R>>;
	/** The libraries in memory, least recently used first. */
	loaded(): R[];
	/** Close every library. */
	closeAll(): Promise<void>;
}

export interface TenantsOptions<R extends LibraryRuntime> {
	/** Build the library `name`. */
	build(name: string | null): Promise<R>;
	/** How many released-able libraries stay in memory. */
	bound: number;
	/** Log a load or a release. */
	log(message: string): void;
}

// code-moniker: ignore[maket-ownership-keeps-behavior-with-its-owner]
// The registry drives the lifecycle of the libraries it keeps.
export function createTenants<R extends LibraryRuntime>(
	options: TenantsOptions<R>,
): Tenants<R> {
	const loaded = new Map<string | null, R>();
	const building = new Map<string | null, Promise<R>>();
	const releasing = new Set<string | null>();

	const trim = async () => {
		const candidates = [...loaded.values()].filter(
			(runtime) => runtime.name !== null,
		);
		let excess = candidates.length - options.bound;
		for (const runtime of candidates) {
			if (excess <= 0) break;
			if (runtime.activity.busy() || releasing.has(runtime.name)) continue;
			excess -= 1;
			releasing.add(runtime.name);
			loaded.delete(runtime.name);
			try {
				await runtime.close();
				options.log(`[tenants] Released ${runtime.name}`);
			} finally {
				releasing.delete(runtime.name);
			}
		}
	};

	const touch = (runtime: R) => {
		loaded.delete(runtime.name);
		loaded.set(runtime.name, runtime);
	};

	const build = async (name: string | null): Promise<R> => {
		const runtime = await options.build(name);
		runtime.activity.onIdle(() => {
			// biome-ignore lint/complexity/noVoid: trimming logs its own outcome
			void trim();
		});
		loaded.set(name, runtime);
		if (name !== null) options.log(`[tenants] Loaded ${name}`);
		return runtime;
	};

	return {
		async acquire(name) {
			let runtime = loaded.get(name);
			while (!runtime) {
				let pending = building.get(name);
				if (!pending) {
					pending = build(name).finally(() => building.delete(name));
					building.set(name, pending);
				}
				const built = await pending;
				runtime = loaded.get(name) === built ? built : undefined;
			}
			touch(runtime);
			const release = runtime.activity.hold();
			await trim();
			return { runtime, release };
		},
		loaded: () => [...loaded.values()],
		async closeAll() {
			await Promise.allSettled([...building.values()]);
			const all = [...loaded.values()];
			loaded.clear();
			const results = await Promise.allSettled(
				all.map((runtime) => runtime.close()),
			);
			const failure = results.find(
				(result): result is PromiseRejectedResult =>
					result.status === "rejected",
			);
			if (failure) throw failure.reason;
		},
	};
}
