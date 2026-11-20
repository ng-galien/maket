/**
 * postgres-instance — a PostgreSQL instance of Maket's own, in one directory:
 * no TCP listener, its Unix socket in that directory, so a caller reaches no
 * other instance. Shared by test-postgres.mjs, e2e-postgres.mjs and
 * start-postgres.ts.
 */

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";

/** initdb, pg_ctl and postgres of one installation: the directory named by
 * the environment variable `variable`, or the one of `postgres` on PATH. */
export function postgresBinaries(variable) {
  const missing = () =>
    new Error(
      `PostgreSQL is needed: install it (initdb, pg_ctl and postgres), or set ${variable} to the bin directory of a PostgreSQL installation.`,
    );
  let directory = process.env[variable];
  if (!directory) {
    try {
      directory = dirname(
        realpathSync(execFileSync("/usr/bin/which", ["postgres"], { encoding: "utf-8", stdio: "pipe" }).trim()),
      );
    } catch {
      throw missing();
    }
  }
  const tools = Object.fromEntries(["initdb", "pg_ctl", "postgres"].map((tool) => [tool, join(directory, tool)]));
  for (const path of Object.values(tools)) if (!existsSync(path)) throw missing();
  return tools;
}

/** The environment without any PG* variable, in the C locale the server
 * needs on macOS. */
export function serverEnvironment() {
  const environment = { ...process.env, LC_ALL: "C", LANG: "C" };
  for (const name of Object.keys(environment)) if (name.startsWith("PG")) delete environment[name];
  return environment;
}

/** Create a cluster in `data` whose superuser is `bootstrapRole`, trusted on
 * the local socket only. */
export function initCluster(tools, data, bootstrapRole, { sync = true } = {}) {
  execFileSync(
    tools.initdb,
    [
      "-D",
      data,
      "-U",
      bootstrapRole,
      "--auth-local=trust",
      "--auth-host=reject",
      ...(sync ? [] : ["--no-sync"]),
      "-E",
      "UTF8",
      "--locale=C",
    ],
    { stdio: "ignore", env: serverEnvironment() },
  );
}

/** Start the instance of `data`, its socket in `socketDirectory`. */
export function startInstance(tools, { data, socketDirectory, port, log, options = [] }) {
  const settings = [`-c listen_addresses=''`, `-k ${socketDirectory}`, `-p ${port}`, ...options].join(" ");
  try {
    execFileSync(tools.pg_ctl, ["-D", data, "-l", log, "-w", "-o", settings, "start"], {
      stdio: "ignore",
      env: serverEnvironment(),
    });
  } catch (error) {
    if (existsSync(log)) process.stderr.write(readFileSync(log, "utf-8"));
    throw error;
  }
}

/** Whether the instance of `data` runs. */
export function instanceRuns(tools, data) {
  return spawnSync(tools.pg_ctl, ["-D", data, "status"], { stdio: "ignore", env: serverEnvironment() }).status === 0;
}

/** Stop the instance of `data` and only that one. */
export function stopInstance(tools, data, mode = "fast") {
  execFileSync(tools.pg_ctl, ["-D", data, "-m", mode, "-w", "stop"], {
    stdio: "ignore",
    env: serverEnvironment(),
  });
}
