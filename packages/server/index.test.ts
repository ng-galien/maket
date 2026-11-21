import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ENTRY = join(dirname(fileURLToPath(import.meta.url)), "index.ts");
const TSX_CLI = createRequire(import.meta.url).resolve("tsx/cli");

describe("server entry point", () => {
	it("refuses PostgreSQL without MAKET_DATA_DIR and writes nothing in the home directory", () => {
		const home = mkdtempSync(join(tmpdir(), "maket-entry-home-"));
		try {
			const env: Record<string, string> = {};
			for (const [name, value] of Object.entries(process.env))
				if (value !== undefined && !/^(MAKET_|PG)/.test(name))
					env[name] = value;
			const run = spawnSync(process.execPath, [TSX_CLI, ENTRY], {
				env: {
					...env,
					HOME: home,
					MAKET_POSTGRES_URL: `postgresql://maket_app@/maket?host=${home}`,
					MAKET_TENANTS: "atelier",
				},
				encoding: "utf-8",
				timeout: 30_000,
			});
			expect(run.status).toBe(1);
			expect(run.stderr).toContain("MAKET_DATA_DIR is required");
			expect(readdirSync(home)).toEqual([]);
		} finally {
			rmSync(home, { recursive: true, force: true });
		}
	}, 40_000);
});
