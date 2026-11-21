#!/usr/bin/env node
/**
 * start-postgres — try Maket on PostgreSQL locally, for named tenants.
 *
 * Builds the client into its own folder, starts a PostgreSQL instance
 * dedicated to Maket (its data kept from one launch to the next, no TCP
 * listener, its Unix socket in its folder, no other instance contacted),
 * installs or upgrades the schema as the owner role, then starts the Maket
 * server on it as the application role. Ctrl-C stops the server, then the
 * instance. A launch first stops the server and the instance a previous
 * launch of the same folder left running when the command itself was killed
 * (scripts/leftover-server.mjs); it signals no other process, and stops if
 * the port is taken.
 *
 * Usage:
 *   npm run start:postgres -- <tenant> [<tenant>…]
 *
 * Each tenant is served at http://<tenant>.localhost:24845/, its files under
 * files/<tenant>/ of the folder.
 *
 * Folder: .maket-postgres/ of the repository, or MAKET_POSTGRES_HOME.
 * Needs initdb, pg_ctl and postgres of one PostgreSQL installation: the
 * directory of `postgres` on PATH, or MAKET_PG_BIN.
 */

import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { installPostgresStore } from "@maket/store-postgres";
import { launchArguments, portFree, recordServer, stopRecordedServer } from "./leftover-server.mjs";
import { initCluster, instanceRuns, postgresBinaries, startInstance, stopInstance } from "./postgres-instance.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const PORT = 24845;
const SOCKET_PORT = 5432;
const ROLES = {
  bootstrap: "maket_bootstrap",
  owner: "maket_owner",
  application: "maket_app",
};
const DATABASE = "maket";
const TENANT_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

function buildClient(home: string): void {
  const vite = join(ROOT, "node_modules", "vite", "bin", "vite.js");
  execFileSync(process.execPath, [vite, "build", "--outDir", join(home, "public"), "--emptyOutDir"], {
    cwd: join(ROOT, "packages", "client"),
    stdio: "inherit",
  });
  execFileSync(process.execPath, [join(ROOT, "scripts", "build-mcp-view.mjs")], {
    cwd: ROOT,
    stdio: "inherit",
  });
}

function serverEnvironment(home: string, tenants: string[]): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env))
    if (!name.startsWith("MAKET_") && !name.startsWith("PG")) environment[name] = value;
  const files = join(home, "files");
  mkdirSync(files, { recursive: true });
  const query = new URLSearchParams({ host: home, port: String(SOCKET_PORT) });
  return {
    ...environment,
    MAKET_POSTGRES_URL: `postgresql://${ROLES.application}@/${DATABASE}?${query}`,
    MAKET_TENANTS: tenants.join(","),
    MAKET_DATA_DIR: files,
    MAKET_PUBLIC_DIR: join(home, "public"),
    MAKET_PORT: String(PORT),
    MAKET_BIND_HOST: "127.0.0.1",
  };
}

/** Start the server and resolve once it listens; reject if it exits first. */
async function startServer(env: NodeJS.ProcessEnv, pidFile: string, home: string): Promise<ChildProcess> {
  const tsx = createRequire(import.meta.url).resolve("tsx/cli");
  const marks = launchArguments(home);
  const server = spawn(process.execPath, [tsx, join(ROOT, "packages", "server", "index.ts"), ...marks], {
    cwd: ROOT,
    env,
    stdio: ["ignore", "inherit", "pipe"],
  });
  if (server.pid) recordServer(pidFile, server.pid, marks);
  await new Promise<void>((listening, exited) => {
    let output = "";
    server.stderr?.on("data", (chunk: Buffer) => {
      process.stderr.write(chunk);
      output += chunk.toString();
      if (output.includes("[boot] HTTP listening on")) listening();
    });
    server.once("exit", (code) => exited(new Error(`The Maket server stopped before listening (${code}).`)));
  });
  return server;
}

async function main(): Promise<void> {
  const tenants = process.argv.slice(2);
  if (
    tenants.length === 0 ||
    tenants.some((tenant) => !TENANT_NAME.test(tenant)) ||
    new Set(tenants).size !== tenants.length
  )
    fail(
      "Usage: npm run start:postgres -- <tenant> [<tenant>…]\nEach tenant name is 1 to 63 lowercase letters, digits or hyphens, starting with a letter or a digit, named once.",
    );
  let tools: ReturnType<typeof postgresBinaries>;
  try {
    tools = postgresBinaries("MAKET_PG_BIN");
  } catch (error) {
    fail((error as Error).message);
  }
  const home = resolve(process.env.MAKET_POSTGRES_HOME || join(ROOT, ".maket-postgres"));
  mkdirSync(home, { recursive: true });
  const pidFile = join(home, "server.pid");
  const leftover = await stopRecordedServer(pidFile, home);
  if (leftover.message) process.stderr.write(`${leftover.message}\n`);
  if (!(await portFree(PORT)))
    fail(`Port ${PORT} is in use by another process; nothing was stopped. Stop that process, then launch again.`);
  buildClient(home);

  const data = join(home, "cluster");
  if (!existsSync(join(data, "PG_VERSION"))) initCluster(tools, data, ROLES.bootstrap);
  if (instanceRuns(tools, data)) stopInstance(tools, data);
  startInstance(tools, {
    data,
    socketDirectory: home,
    port: SOCKET_PORT,
    log: join(home, "postgres.log"),
  });
  let server: ChildProcess | null = null;
  let stopping = false;
  const stop = async (code: number) => {
    if (stopping) return;
    stopping = true;
    if (server && server.exitCode === null && server.signalCode === null) {
      server.kill("SIGTERM");
      await once(server, "exit");
    }
    rmSync(pidFile, { force: true });
    try {
      stopInstance(tools, data);
    } catch {}
    process.exit(code);
  };
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void stop(0));
  try {
    await installPostgresStore({
      host: home,
      port: SOCKET_PORT,
      bootstrapRole: ROLES.bootstrap,
      ownerRole: ROLES.owner,
      applicationRole: ROLES.application,
      database: DATABASE,
    });
    server = await startServer(serverEnvironment(home, tenants), pidFile, home);
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n`);
    await stop(1);
    return;
  }
  server.once("exit", (code) => void stop(code ?? 1));
  process.stdout.write(
    [
      "",
      "Maket sur PostgreSQL",
      ...tenants.map(
        (tenant) =>
          `  ${tenant} — application http://${tenant}.localhost:${PORT}/ — MCP http://${tenant}.localhost:${PORT}/mcp`,
      ),
      "  Ctrl-C arrête le serveur puis l'instance ; les données restent.",
      "",
    ].join("\n"),
  );
}

await main();
