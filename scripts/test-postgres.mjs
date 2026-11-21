#!/usr/bin/env node
/**
 * test-postgres — run the PostgreSQL Store tests on a throwaway instance.
 *
 * Creates a PostgreSQL cluster in a new temporary directory, started with no
 * TCP listener and its Unix socket in that same directory, so the tests can
 * reach no other instance. Runs the Vitest projects of vitest.postgres.config.ts
 * (packages/store-postgres and the server tests on PostgreSQL), whose global
 * setups create the roles and their databases, then stops the instance and
 * deletes the directory, whatever the outcome.
 *
 * Usage:
 *   npm run test:postgres [-- <vitest arguments>]
 *
 * Needs initdb, pg_ctl and postgres of one PostgreSQL installation: the
 * directory of `postgres` found on PATH, or MAKET_TEST_PG_BIN.
 */

import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { initCluster, postgresBinaries, startInstance, stopInstance } from "./postgres-instance.mjs";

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

function freePort() {
  return 40000 + Math.floor(Math.random() * 20000);
}

function runVitest(environment) {
  return new Promise((resolve) => {
    const child = spawn("npx", ["vitest", "run", "--config", "vitest.postgres.config.ts", ...process.argv.slice(2)], {
      cwd: ROOT,
      stdio: "inherit",
      env: environment,
    });
    child.on("exit", (code, signal) => resolve(signal ? 1 : (code ?? 1)));
  });
}

async function main() {
  const tools = postgresBinaries("MAKET_TEST_PG_BIN");
  const directory = mkdtempSync(join(tmpdir(), "mkpg-"));
  const data = join(directory, "data");
  const port = freePort();
  let started = false;
  const cleanup = () => {
    if (started) {
      try {
        stopInstance(tools, data, "immediate");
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
    initCluster(tools, data, ROLES.bootstrap, { sync: false });
    started = true;
    startInstance(tools, {
      data,
      socketDirectory: directory,
      port,
      log: join(directory, "server.log"),
      options: ["-c fsync=off", "-c log_line_prefix='%a: '"],
    });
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
