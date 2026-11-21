import { describe, expect, it } from "vitest";
import { createActivity } from "./services/activity.js";
import { createTenants, type LibraryRuntime } from "./tenants.js";

interface FakeRuntime extends LibraryRuntime {
	closed: boolean;
}

describe("tenants", () => {
	it("builds a tenant again for a call when another call released it before the first one held it", async () => {
		const builds: string[] = [];
		let onLoaded: (message: string) => void = () => {};
		const tenants = createTenants<FakeRuntime>({
			bound: 1,
			log: (message) => onLoaded(message),
			async build(name) {
				builds.push(String(name));
				const runtime: FakeRuntime = {
					name,
					activity: createActivity(),
					closed: false,
					async close() {
						runtime.closed = true;
					},
				};
				return runtime;
			},
		});
		const y = await tenants.acquire("y");
		y.release();
		let other: Promise<unknown> | null = null;
		onLoaded = (message) => {
			if (message !== "[tenants] Loaded x" || other) return;
			// Between the build of x and the hold of its caller, another call
			// uses y, which releases x, held by nothing yet.
			other = tenants.acquire("y");
		};
		const x = await tenants.acquire("x");
		await other;
		expect(x.runtime.closed).toBe(false);
		expect(builds.filter((name) => name === "x")).toHaveLength(2);
	});
});
