#!/usr/bin/env node
/**
 * test-postgres — run the PostgreSQL Store tests on a throwaway instance.
 *
 * Creates a PostgreSQL cluster in a new temporary directory, started with no
 * TCP listener and its Unix socket in that same directory, so the tests can
 * reach no other instance. Runs the Vitest project of packages/store-postgres,
 * whose global setup creates the roles and the database, then stops the
 * instance and deletes the directory, whatever the outcome.
 *
 * Usage:
 *   npm run test:postgres [-- <vitest arguments>]
 *
 * Needs initdb, pg_ctl and postgres of one PostgreSQL installation: the
 * directory of `postgres` found on PATH, or MAKET_TEST_PG_BIN.
 */

import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const ROLES = {
  bootstrap: "maket_bootstrap",
  owner: "maket_owner",
  application: "maket_app",
  superuser: "maket_super",
  bypass: "maket_bypass",
  member: "maket_member",
};
const DATABASE = "maket_test";

function binaries() {
  const fromEnv = process.env.MAKET_TEST_PG_BIN;
  const directory = fromEnv
    ? fromEnv
    : dirname(realpathSync(execFileSync("/usr/bin/which", ["postgres"], { encoding: "utf-8" }).trim()));
  const tools = Object.fromEntries(["initdb", "pg_ctl", "postgres"].map((tool) => [tool, join(directory, tool)]));
  for (const path of Object.values(tools))
    if (!existsSync(path)) throw new Error(`${path} is missing; set MAKET_TEST_PG_BIN to a PostgreSQL bin directory.`);
  return tools;
}

/** The environment without any PG* variable, in the C locale the server
 * needs on macOS. */
function serverEnvironment() {
  const environment = { ...process.env, LC_ALL: "C", LANG: "C" };
  for (const name of Object.keys(environment)) if (name.startsWith("PG")) delete environment[name];
  return environment;
}

function freePort() {
  return 40000 + Math.floor(Math.random() * 20000);
}

function runVitest(environment) {
  return new Promise((resolve) => {
    const child = spawn(
      "npx",
      ["vitest", "run", "--config", "packages/store-postgres/vitest.config.ts", ...process.argv.slice(2)],
      { cwd: ROOT, stdio: "inherit", env: environment },
    );
    child.on("exit", (code, signal) => resolve(signal ? 1 : (code ?? 1)));
  });
}

async function main() {
  const tools = binaries();
  const directory = mkdtempSync(join(tmpdir(), "mkpg-"));
  const data = join(directory, "data");
  const port = freePort();
  let started = false;
  const cleanup = () => {
    if (started) {
      try {
        execFileSync(tools.pg_ctl, ["-D", data, "-m", "immediate", "-w", "stop"], {
          stdio: "ignore",
          env: serverEnvironment(),
        });
      } catch {}
      started = false;
    }
    rmSync(directory, { recursive: true, force: true });
  };
  for (const signal of ["SIGINT", "SIGTERM"])
    process.on(signal, () => {
      cleanup();
      process.exit(130);
    });
  try {
    execFileSync(
      tools.initdb,
      ["-D", data, "-U", ROLES.bootstrap, "--auth=trust", "--no-sync", "-E", "UTF8", "--locale=C"],
      { stdio: "ignore", env: serverEnvironment() },
    );
    const log = join(directory, "server.log");
    started = true;
    try {
      execFileSync(
        tools.pg_ctl,
        ["-D", data, "-l", log, "-w", "-o", `-c listen_addresses='' -k ${directory} -p ${port} -c fsync=off`, "start"],
        { stdio: "ignore", env: serverEnvironment() },
      );
    } catch (error) {
      if (existsSync(log)) process.stderr.write(readFileSync(log, "utf-8"));
      throw error;
    }
    const environment = { ...process.env };
    for (const name of Object.keys(environment)) if (name.startsWith("PG")) delete environment[name];
    environment.MAKET_TEST_POSTGRES = JSON.stringify({
      directory,
      port,
      database: DATABASE,
      roles: ROLES,
    });
    process.exitCode = await runVitest(environment);
  } finally {
    cleanup();
  }
}

await main();
