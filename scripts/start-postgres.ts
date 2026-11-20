#!/usr/bin/env node
/**
 * start-postgres — try Maket on PostgreSQL locally, for one named tenant.
 *
 * Builds the client into its own folder, starts a PostgreSQL instance
 * dedicated to Maket (its data kept from one launch to the next, no TCP
 * listener, its Unix socket in its folder, no other instance contacted),
 * installs or upgrades the schema as the owner role, then starts the Maket
 * server on it as the application role. Ctrl-C stops the server, then the
 * instance. A launch first stops the server and the instance a previous
 * launch of the same folder left running when the command itself was killed.
 *
 * Usage:
 *   npm run start:postgres -- <tenant>
 *
 * Folder: .maket-postgres/ of the repository, or MAKET_POSTGRES_HOME.
 * Needs initdb, pg_ctl and postgres of one PostgreSQL installation: the
 * directory of `postgres` on PATH, or MAKET_PG_BIN.
 */

import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { installPostgresStore } from "@maket/store-postgres";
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

function serverEnvironment(home: string, tenant: string): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env))
    if (!name.startsWith("MAKET_") && !name.startsWith("PG")) environment[name] = value;
  const files = join(home, "files", tenant);
  mkdirSync(files, { recursive: true });
  const query = new URLSearchParams({ host: home, port: String(SOCKET_PORT) });
  return {
    ...environment,
    MAKET_POSTGRES_URL: `postgresql://${ROLES.application}@/${DATABASE}?${query}`,
    MAKET_TENANT: tenant,
    MAKET_DATA_DIR: files,
    MAKET_SETTINGS_FILE: join(files, "settings.json"),
    MAKET_PUBLIC_DIR: join(home, "public"),
    MAKET_PORT: String(PORT),
    MAKET_BIND_HOST: "127.0.0.1",
  };
}

/** Start the server and resolve once it listens; reject if it exits first. */
async function startServer(env: NodeJS.ProcessEnv, pidFile: string): Promise<ChildProcess> {
  const tsx = createRequire(import.meta.url).resolve("tsx/cli");
  const server = spawn(process.execPath, [tsx, join(ROOT, "packages", "server", "index.ts")], {
    cwd: ROOT,
    env,
    stdio: ["ignore", "inherit", "pipe"],
  });
  if (server.pid) writeFileSync(pidFile, String(server.pid));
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

/** Whether `pid` is a Maket server this command started. */
function isOwnServer(pid: number): boolean {
  try {
    const command = execFileSync("ps", ["-p", String(pid), "-o", "command="], { encoding: "utf-8" });
    return command.includes(join(ROOT, "packages", "server", "index.ts"));
  } catch {
    return false;
  }
}

/** Stop the server a previous launch of this folder left running when the
 * command itself was killed, before anything else uses the port. */
async function stopLeftoverServer(pidFile: string): Promise<void> {
  if (!existsSync(pidFile)) return;
  const pid = Number(readFileSync(pidFile, "utf-8"));
  if (Number.isInteger(pid) && pid > 0 && isOwnServer(pid)) {
    process.kill(pid, "SIGTERM");
    for (let waited = 0; waited < 10_000 && isOwnServer(pid); waited += 200)
      await new Promise((done) => setTimeout(done, 200));
    if (isOwnServer(pid)) process.kill(pid, "SIGKILL");
  }
  rmSync(pidFile, { force: true });
}

async function main(): Promise<void> {
  const tenant = process.argv[2] ?? "";
  if (!TENANT_NAME.test(tenant))
    fail(
      "Usage: npm run start:postgres -- <tenant>\nThe tenant name is 1 to 63 lowercase letters, digits or hyphens, starting with a letter or a digit.",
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
  await stopLeftoverServer(pidFile);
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
    server = await startServer(serverEnvironment(home, tenant), pidFile);
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n`);
    await stop(1);
    return;
  }
  server.once("exit", (code) => void stop(code ?? 1));
  process.stdout.write(
    [
      "",
      `Maket sur PostgreSQL, locataire ${tenant}`,
      `  Application : http://127.0.0.1:${PORT}/`,
      `  MCP : http://127.0.0.1:${PORT}/mcp`,
      "  Ctrl-C arrête le serveur puis l'instance ; les données restent.",
      "",
    ].join("\n"),
  );
}

await main();
