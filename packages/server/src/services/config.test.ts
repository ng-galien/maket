import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	createConfig,
	ensureDirs,
	libraryConfig,
	loadEnvFile,
} from "./config.js";

describe("createConfig", () => {
	it("keeps remote access opt-in and accepts only exact canonical HTTPS origins", () => {
		expect(createConfig({ env: {} }).TRUSTED_ORIGINS).toEqual([]);
		const origin = "https://maket.example.ts.net:18448";
		expect(
			createConfig({ env: { MAKET_TRUSTED_ORIGINS: JSON.stringify([origin]) } })
				.TRUSTED_ORIGINS,
		).toEqual([origin]);
		for (const value of [
			"not json",
			"{}",
			"[42]",
			'["http://maket.example.ts.net"]',
			'["https://*.ts.net"]',
			'["https://user:pass@maket.example.ts.net"]',
			'["https://maket.example.ts.net/path"]',
			'["https://maket.example.ts.net/"]',
			'["https://maket.example.ts.net?x=1"]',
		])
			expect(() =>
				createConfig({ env: { MAKET_TRUSTED_ORIGINS: value } }),
			).toThrow();
	});

	it("accepts a gateway browser base path and rejects unsafe paths", () => {
		expect(
			createConfig({ env: { MAKET_BASE_PATH: "/mobile/apps/maket" } })
				.BASE_PATH,
		).toBe("/mobile/apps/maket");
		for (const value of [
			"mobile/apps/maket",
			"/mobile/../maket",
			"/mobile/apps/maket/",
			"/mobile//maket",
			'/x" onload="x',
		]) {
			expect(() => createConfig({ env: { MAKET_BASE_PATH: value } })).toThrow(
				"MAKET_BASE_PATH",
			);
		}
	});
	it("keeps 64 documents in memory by default, reads MAKET_DOCUMENT_CACHE_SIZE and refuses an invalid bound", () => {
		expect(createConfig({ env: {} }).DOCUMENT_CACHE_SIZE).toBe(64);
		expect(
			createConfig({ env: { MAKET_DOCUMENT_CACHE_SIZE: "8" } })
				.DOCUMENT_CACHE_SIZE,
		).toBe(8);
		for (const value of ["0", "-3", "2.5", "many"]) {
			expect(() =>
				createConfig({ env: { MAKET_DOCUMENT_CACHE_SIZE: value } }),
			).toThrow("MAKET_DOCUMENT_CACHE_SIZE");
		}
	});
	it("uses MAKET_DATA_DIR when set", () => {
		const cfg = createConfig({
			env: { MAKET_DATA_DIR: "/custom/dir" },
			homedir: () => "/home/u",
		});
		expect(cfg.DATA_DIR).toBe("/custom/dir");
		expect(cfg.ASSETS_DIR).toBe("/custom/dir/assets");
		expect(cfg.DOCS_DIR).toBe("/custom/dir/documents");
		expect(cfg.EXPORTS_DIR).toBe("/custom/dir/exports");
		expect(cfg.DB_PATH).toBe("/custom/dir/documents.db");
	});

	it("falls back to ~/.maket when MAKET_DATA_DIR is absent", () => {
		const cfg = createConfig({
			env: {},
			homedir: () => "/home/u",
		});
		expect(cfg.DATA_DIR).toBe("/home/u/.maket");
	});

	describe("Store", () => {
		const URL = "postgresql://maket_app@/maket?host=/tmp/socket";
		const homedir = vi.fn(() => "/home/u");

		beforeEach(() => homedir.mockClear());

		it("composes on SQLite without any PostgreSQL variable, as before", () => {
			const cfg = createConfig({ env: {}, homedir });
			expect(cfg.STORE).toEqual({
				kind: "sqlite",
				path: "/home/u/.maket/documents.db",
			});
			expect(cfg.DATA_DIR).toBe("/home/u/.maket");
			expect(cfg.SETTINGS_PATH).toBe("/home/u/.maket/settings.json");
		});

		it("composes on PostgreSQL with both variables and keeps every file under MAKET_DATA_DIR", () => {
			const cfg = createConfig({
				env: {
					MAKET_POSTGRES_URL: URL,
					MAKET_TENANTS: "atelier,essai",
					MAKET_DATA_DIR: "/srv/maket",
				},
				homedir,
			});
			expect(cfg.STORE).toEqual({
				kind: "postgres",
				url: URL,
				tenants: ["atelier", "essai"],
			});
			expect(cfg.DATA_DIR).toBe("/srv/maket");
			expect(cfg.TENANT_CACHE_SIZE).toBe(16);
			expect(cfg.POSTGRES_POOL_SIZE).toBe(10);
			const library = libraryConfig(cfg, "atelier");
			expect(library).toMatchObject({
				TENANT: "atelier",
				DATA_DIR: "/srv/maket/atelier",
				ASSETS_DIR: "/srv/maket/atelier/assets",
				EXPORTS_DIR: "/srv/maket/atelier/exports",
				SETTINGS_PATH: "/srv/maket/atelier/settings.json",
			});
			expect(homedir).not.toHaveBeenCalled();
		});

		it("refuses an incomplete or ambiguous PostgreSQL configuration, naming the variable", () => {
			const refusals: [Record<string, string>, string][] = [
				[{ MAKET_POSTGRES_URL: URL, MAKET_DATA_DIR: "/d" }, "MAKET_TENANTS"],
				[
					{ MAKET_TENANTS: "atelier", MAKET_DATA_DIR: "/d" },
					"MAKET_POSTGRES_URL",
				],
				[
					{
						MAKET_POSTGRES_URL: URL,
						MAKET_TENANTS: "atelier",
						MAKET_DATA_DIR: "/d",
						MAKET_DB: "/d/documents.db",
					},
					"MAKET_DB",
				],
				[
					{ MAKET_POSTGRES_URL: URL, MAKET_TENANTS: "atelier" },
					"MAKET_DATA_DIR",
				],
				[
					{
						MAKET_POSTGRES_URL: URL,
						MAKET_TENANT: "atelier",
						MAKET_DATA_DIR: "/d",
					},
					"MAKET_TENANT is replaced by MAKET_TENANTS, a comma-separated list of tenants.",
				],
				[
					{
						MAKET_POSTGRES_URL: URL,
						MAKET_TENANTS: "a,a",
						MAKET_DATA_DIR: "/d",
					},
					"MAKET_TENANTS",
				],
				[
					{
						MAKET_POSTGRES_URL: URL,
						MAKET_TENANTS: "atelier",
						MAKET_DATA_DIR: "/d",
						MAKET_BASE_PATH: "/maket",
					},
					"MAKET_BASE_PATH",
				],
				[
					{
						MAKET_POSTGRES_URL: URL,
						MAKET_TENANTS: "atelier",
						MAKET_DATA_DIR: "/d",
						MAKET_TRUSTED_ORIGINS: JSON.stringify([
							"https://maket.example.ts.net",
						]),
					},
					"MAKET_TRUSTED_ORIGINS",
				],
				[
					{
						MAKET_POSTGRES_URL: URL,
						MAKET_TENANTS: "atelier",
						MAKET_DATA_DIR: "/d",
						MAKET_TENANT_CACHE_SIZE: "0",
					},
					"MAKET_TENANT_CACHE_SIZE",
				],
				[
					{
						MAKET_POSTGRES_URL: URL,
						MAKET_TENANTS: "atelier",
						MAKET_DATA_DIR: "/d",
						MAKET_POSTGRES_POOL_SIZE: "many",
					},
					"MAKET_POSTGRES_POOL_SIZE",
				],
			];
			for (const [env, variable] of refusals)
				expect(() => createConfig({ env, homedir })).toThrow(variable);
			expect(homedir).not.toHaveBeenCalled();
		});

		it("accepts lowercase letters, digits and hyphens as tenant names, and nothing else", () => {
			const env = (tenants: string) => ({
				MAKET_POSTGRES_URL: URL,
				MAKET_TENANTS: tenants,
				MAKET_DATA_DIR: "/d",
			});
			expect(
				createConfig({
					env: env(`atelier,essai-2,7a,${"a".repeat(63)}`),
					homedir,
				}).STORE,
			).toEqual({
				kind: "postgres",
				url: URL,
				tenants: ["atelier", "essai-2", "7a", "a".repeat(63)],
			});
			for (const tenants of [
				"Atelier",
				"a_b",
				"-a",
				"a".repeat(64),
				"a b",
				"a,",
				",",
			])
				expect(() => createConfig({ env: env(tenants), homedir })).toThrow(
					"MAKET_TENANTS",
				);
		});
	});

	it("respects MAKET_DB override", () => {
		const cfg = createConfig({
			env: { MAKET_DB: "/tmp/custom.db" },
			homedir: () => "/home/u",
		});
		expect(cfg.DB_PATH).toBe("/tmp/custom.db");
	});

	it("APP_TITLE defaults to 'Maket'", () => {
		const cfg = createConfig({ env: {}, homedir: () => "/home/u" });
		expect(cfg.APP_TITLE).toBe("Maket");
	});

	it("APP_TITLE honors MAKET_TITLE", () => {
		const cfg = createConfig({
			env: { MAKET_TITLE: "Custom" },
			homedir: () => "/home/u",
		});
		expect(cfg.APP_TITLE).toBe("Custom");
	});

	it("APP_SUBTITLE defaults to empty string", () => {
		const cfg = createConfig({ env: {}, homedir: () => "/home/u" });
		expect(cfg.APP_SUBTITLE).toBe("");
	});

	it("MAKET_PORT is parsed as number", () => {
		const cfg = createConfig({
			env: { MAKET_PORT: "4000" },
			homedir: () => "/home/u",
		});
		expect(cfg.PORT).toBe(4000);
	});

	it("MAKET_PORT defaults to 24842 when unset", () => {
		const cfg = createConfig({ env: {}, homedir: () => "/home/u" });
		expect(cfg.PORT).toBe(24842);
	});

	it("reads env from process.env by default", () => {
		const prev = process.env.MAKET_TITLE;
		process.env.MAKET_TITLE = "FromProcess";
		try {
			const cfg = createConfig();
			expect(cfg.APP_TITLE).toBe("FromProcess");
		} finally {
			if (prev === undefined) delete process.env.MAKET_TITLE;
			else process.env.MAKET_TITLE = prev;
		}
	});
});

describe("ensureDirs", () => {
	let tmp: string;
	beforeEach(() => {
		tmp = mkdtempSync(join(tmpdir(), "maket-config-"));
	});
	afterEach(() => {
		rmSync(tmp, { recursive: true, force: true });
	});

	it("creates the writable directories if missing", () => {
		const cfg = createConfig({
			env: { MAKET_DATA_DIR: tmp },
			homedir: () => "/nowhere",
		});
		ensureDirs(cfg);
		// Running again is a no-op (no throw)
		ensureDirs(cfg);
	});
});

describe("loadEnvFile", () => {
	let tmp: string;
	beforeEach(() => {
		tmp = mkdtempSync(join(tmpdir(), "maket-env-"));
	});
	afterEach(() => {
		rmSync(tmp, { recursive: true, force: true });
	});

	it("loads a .env from the given project root when present", () => {
		const key = "MAKET_TEST_VAR_FROM_ENV_FILE";
		const prev = process.env[key];
		delete process.env[key];
		writeFileSync(join(tmp, ".env"), `${key}=hello\n`);
		try {
			loadEnvFile(tmp);
			expect(process.env[key]).toBe("hello");
		} finally {
			if (prev === undefined) delete process.env[key];
			else process.env[key] = prev;
		}
	});

	it("is a no-op when .env is absent (no throw)", () => {
		loadEnvFile(tmp);
		// No assertion — just ensure no exception.
	});
});
