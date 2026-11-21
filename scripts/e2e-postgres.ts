#!/usr/bin/env node
/**
 * e2e-postgres — run the existing browser suite on a Maket server composed on
 * PostgreSQL, on a throwaway instance.
 *
 * Creates a PostgreSQL instance in a new temporary directory (no TCP
 * listener, connections logged), installs the schema, then runs the
 * Playwright suite with the server on tenant "e2e" and every isolated server
 * on a tenant of its own. Fails unless the shared server and the isolated
 * servers did compose on PostgreSQL, even when Playwright passed. Stops the
 * instance and deletes the directory, whatever the outcome.
 *
 * Usage:
 *   npm run test:e2e:postgres [-- <playwright arguments>]
 *
 * Needs initdb, pg_ctl and postgres of one PostgreSQL installation: the
 * directory of `postgres` on PATH, or MAKET_TEST_PG_BIN.
 */

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { installPostgresStore } from "@maket/store-postgres";
import { initCluster, postgresBinaries, startInstance, stopInstance } from "./postgres-instance.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const NPM = process.platform === "win32" ? "npm.cmd" : "npm";
const ROLES = {
  bootstrap: "maket_bootstrap",
  owner: "maket_owner",
  application: "maket_app",
};
const DATABASE = "maket_e2e";
const TENANT = "e2e";

function run(environment: NodeJS.ProcessEnv): Promise<number> {
  return new Promise((done) => {
    const child = spawn(NPM, ["run", "test:e2e", "--", ...process.argv.slice(2)], {
      cwd: ROOT,
      stdio: "inherit",
      env: environment,
    });
    child.on("exit", (code, signal) => done(signal ? 1 : (code ?? 1)));
  });
}

/** The reasons the run cannot count as a run on PostgreSQL. */
function compositionGaps(instanceLog: string): string[] {
  const gaps: string[] = [];
  const serverLog = join(ROOT, ".e2e-maket", "server.log");
  const shared = existsSync(serverLog) ? readFileSync(serverLog, "utf-8") : "";
  if (!shared.includes(`[boot] Store: PostgreSQL, tenants ${TENANT}`))
    gaps.push(`${serverLog} has no "[boot] Store: PostgreSQL, tenants ${TENANT}" line.`);
  if (!shared.includes(`[tenants] Loaded ${TENANT}`))
    gaps.push(`${serverLog} has no "[tenants] Loaded ${TENANT}" line.`);
  if (shared.includes("[boot] Store: SQLite")) gaps.push(`${serverLog} shows a server composed on SQLite.`);
  const log = existsSync(instanceLog) ? readFileSync(instanceLog, "utf-8") : "";
  const authorized = log
    .split("\n")
    .filter((line) => line.includes(`connection authorized: user=${ROLES.application}`));
  for (const name of ["maket-e2e-shared", "maket-e2e-isolated"])
    if (!authorized.some((line) => line.includes(`application_name=${name}`)))
      gaps.push(`The instance saw no connection of the application role named ${name}.`);
  return gaps;
}

async function main(): Promise<void> {
  const tools = postgresBinaries("MAKET_TEST_PG_BIN");
  const directory = mkdtempSync(join(tmpdir(), "mkpg-e2e-"));
  const data = join(directory, "data");
  const instanceLog = join(directory, "server.log");
  const port = 40000 + Math.floor(Math.random() * 20000);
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
  for (const signal of ["SIGINT", "SIGTERM"] as const)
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
      log: instanceLog,
      options: ["-c fsync=off", "-c log_connections=on"],
    });
    await installPostgresStore({
      host: directory,
      port,
      bootstrapRole: ROLES.bootstrap,
      ownerRole: ROLES.owner,
      applicationRole: ROLES.application,
      database: DATABASE,
    });
    const environment: NodeJS.ProcessEnv = {};
    for (const [name, value] of Object.entries(process.env))
      if (!name.startsWith("PG") && !name.startsWith("MAKET_")) environment[name] = value;
    const query = new URLSearchParams({
      host: directory,
      port: String(port),
      application_name: "maket-e2e-shared",
    });
    const code = await run({
      ...environment,
      CI: "1",
      MAKET_POSTGRES_URL: `postgresql://${ROLES.application}@/${DATABASE}?${query}`,
      MAKET_TENANTS: TENANT,
      E2E_BASE_URL: `http://${TENANT}.localhost:3399`,
    });
    const gaps = compositionGaps(instanceLog);
    for (const gap of gaps) process.stderr.write(`[e2e-postgres] ${gap}\n`);
    if (gaps.length === 0)
      process.stdout.write("[e2e-postgres] The shared server and the isolated servers composed on PostgreSQL.\n");
    process.exitCode = code !== 0 ? code : gaps.length > 0 ? 1 : 0;
  } finally {
    cleanup();
  }
}

await main();
