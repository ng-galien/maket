import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Shell = Record<string, unknown>;

function shellStore(initial: Shell) {
	let state = { ...initial };
	const listeners = new Set<() => void>();
	return {
		get: () => state,
		set(next: Shell) {
			state = { ...state, ...next };
			for (const listener of listeners) listener();
		},
		adapter(
			restore = vi.fn((shell: Shell) => {
				state = { ...state, ...shell };
			}),
		) {
			return {
				read: () => state,
				restore,
				subscribe: (listener: () => void) => {
					listeners.add(listener);
					return () => listeners.delete(listener);
				},
			};
		},
	};
}

describe("mobile history across a desktop interval", () => {
	beforeEach(() => {
		vi.resetModules();
		history.replaceState(null, "");
	});

	it("keeps the panel chosen on desktop when the reader comes back", async () => {
		const { installMobileHistory } = await import("./mobileHistory");
		const store = shellStore({ libraryView: "docs", libraryOpen: true });
		installMobileHistory(store.adapter())();

		store.set({ libraryView: "exchange" });
		const restore = vi.fn();
		installMobileHistory(store.adapter(restore))();

		expect(restore).not.toHaveBeenCalled();
		expect(store.get().libraryView).toBe("exchange");
	});

	it("keeps a change made in the reader once back on desktop", async () => {
		const { installMobileHistory } = await import("./mobileHistory");
		const store = shellStore({ libraryView: "docs", libraryOpen: true });
		const uninstall = installMobileHistory(store.adapter());
		store.set({ libraryView: "photos" });
		uninstall();

		expect(store.get().libraryView).toBe("photos");
	});

	it("restores the reader state after a page reload", async () => {
		const first = await import("./mobileHistory");
		const before = shellStore({ libraryView: "photos", libraryOpen: true });
		first.installMobileHistory(before.adapter())();

		vi.resetModules();
		const reloaded = await import("./mobileHistory");
		const after = shellStore({ libraryView: "docs", libraryOpen: true });
		const uninstall = reloaded.installMobileHistory(after.adapter());

		expect(after.get().libraryView).toBe("photos");
		uninstall();
		expect(after.get().libraryView).toBe("docs");
	});

	it("keeps a panel state opened on desktop when the reader comes back", async () => {
		const { installMobileHistory, useMobileHistoryState } = await import(
			"./mobileHistory"
		);
		const store = shellStore({ libraryView: "exchange", libraryOpen: true });
		installMobileHistory(store.adapter())();
		const { result } = renderHook(() =>
			useMobileHistoryState("messages:compose", false),
		);

		act(() => result.current[1](true));
		let uninstall = () => {};
		act(() => {
			uninstall = installMobileHistory(store.adapter());
		});

		expect(result.current[0]).toBe(true);
		act(() => uninstall());
		expect(result.current[0]).toBe(true);
	});

	it("gives back a desktop search unmounted during the reading", async () => {
		const { installMobileHistory, useMobileHistoryState } = await import(
			"./mobileHistory"
		);
		const store = shellStore({ libraryView: "docs", libraryOpen: true });
		const first = renderHook(() =>
			useMobileHistoryState("library:docs-search", "", "context"),
		);
		act(() => first.result.current[1]("menu"));
		first.unmount();
		installMobileHistory(store.adapter())();

		const second = renderHook(() =>
			useMobileHistoryState("library:docs-search", "", "context"),
		);
		expect(second.result.current[0]).toBe("menu");
	});

	it("starts a desktop remount afresh without a reading in between", async () => {
		const { useMobileHistoryState } = await import("./mobileHistory");
		const first = renderHook(() =>
			useMobileHistoryState("library:docs-search", "", "context"),
		);
		act(() => first.result.current[1]("menu"));
		first.unmount();

		const second = renderHook(() =>
			useMobileHistoryState("library:docs-search", "", "context"),
		);
		expect(second.result.current[0]).toBe("");
	});

	it("drops what the reader forced by itself when nothing was done", async () => {
		const { applyMobileDefault, installMobileHistory } = await import(
			"./mobileHistory"
		);
		const store = shellStore({ libraryView: "docs", libraryOpen: false });
		const uninstall = installMobileHistory(store.adapter());
		applyMobileDefault(() =>
			store.set({ libraryView: "structured-workspaces", libraryOpen: true }),
		);
		uninstall();

		expect(store.get()).toMatchObject({
			libraryView: "docs",
			libraryOpen: false,
		});
	});

	it("keeps the panel the person chose in the reader", async () => {
		const { beginMobileNavigation, installMobileHistory } = await import(
			"./mobileHistory"
		);
		const store = shellStore({ libraryView: "docs", libraryOpen: false });
		const uninstall = installMobileHistory(store.adapter());
		beginMobileNavigation();
		store.set({ libraryView: "photos", libraryOpen: true });
		uninstall();

		expect(store.get()).toMatchObject({
			libraryView: "photos",
			libraryOpen: true,
		});
	});

	it("gives back a composer the reader showed in its own panel", async () => {
		const { installMobileHistory, useMobileHistoryState } = await import(
			"./mobileHistory"
		);
		const store = shellStore({ libraryView: "exchange", libraryOpen: true });
		const desktop = renderHook(() =>
			useMobileHistoryState("messages:compose", false),
		);
		act(() => desktop.result.current[1](true));
		desktop.unmount();
		let uninstall = () => {};
		act(() => {
			uninstall = installMobileHistory(store.adapter());
		});
		const reader = renderHook(() =>
			useMobileHistoryState("messages:compose", false),
		);
		expect(reader.result.current[0]).toBe(true);
		reader.unmount();
		act(() => uninstall());

		const back = renderHook(() =>
			useMobileHistoryState("messages:compose", false),
		);
		expect(back.result.current[0]).toBe(true);
	});

	it("gives the reader's own changes back through undo when given", async () => {
		const { applyMobileDefault, installMobileHistory } = await import(
			"./mobileHistory"
		);
		const store = shellStore({ libraryView: "docs", libraryOpen: false });
		const undo = vi.fn();
		const uninstall = installMobileHistory({ ...store.adapter(), undo });
		applyMobileDefault(() =>
			store.set({ libraryView: "structured-workspaces", libraryOpen: true }),
		);
		uninstall();

		expect(undo).toHaveBeenCalledWith({
			libraryView: "docs",
			libraryOpen: false,
		});
	});
});
