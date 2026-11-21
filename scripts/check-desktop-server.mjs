#!/usr/bin/env node
/**
 * check-desktop-server — start the server of the desktop application, built
 * with the options of the desktop main bundle, in the Node runtime of the
 * repository's Electron (ELECTRON_RUN_AS_NODE): no window, no userData, no
 * desktop port. Checks that it composes on SQLite in a temporary data
 * directory it creates itself, as at a first launch, although PostgreSQL
 * variables are in its environment, lists its
 * MCP tools, stops cleanly, and writes nothing under the home directory.
 *
 * It does not launch the Electron application itself.
 *
 * Usage:
 *   node scripts/check-desktop-server.mjs
 */

import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { build } from "esbuild";
import { DESKTOP_MAIN_BUILD } from "./desktop-build-options.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const ELECTRON = createRequire(import.meta.url)("electron");

const ENTRY = `
import { WorkspaceController } from "./workspace-controller.ts";
const browserPool = {
  async get() { throw new Error("Rendering is not used by this check"); },
  async dispose() {},
};
const controller = new WorkspaceController({
  version: "check",
  packageDir: process.env.CHECK_PACKAGE_DIR,
  port: Number(process.env.CHECK_PORT),
  browserPool,
});
await controller.start(process.env.CHECK_DATA_DIR);
process.stdout.write("READY " + controller.state().url + " " + process.versions.electron + "\\n");
process.on("SIGTERM", async () => {
  await controller.stop();
  process.exit(0);
});
setInterval(() => {}, 60_000);
`;

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => resolve(typeof address === "object" && address ? address.port : 0));
    });
  });
}

const scratch = mkdtempSync(join(tmpdir(), "maket-desktop-check-"));
const home = join(scratch, "home");
const dataDir = join(scratch, "data");
mkdirSync(home);
let child;
try {
  const bundle = join(scratch, "desktop-server.mjs");
  await build({
    ...DESKTOP_MAIN_BUILD,
    stdin: { contents: ENTRY, resolveDir: join(ROOT, "packages", "desktop", "src"), loader: "ts" },
    outfile: bundle,
    logLevel: "warning",
  });
  const port = await freePort();
  child = spawn(ELECTRON, [bundle], {
    cwd: scratch,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      HOME: home,
      MAKET_SETTINGS_FILE: join(scratch, "settings.json"),
      MAKET_POSTGRES_URL: `postgresql://maket_app@/maket?host=${scratch}`,
      MAKET_TENANT: "check",
      MAKET_TENANTS: "check",
      CHECK_PACKAGE_DIR: ROOT,
      CHECK_PORT: String(port),
      CHECK_DATA_DIR: dataDir,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  let electron = "";
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`The desktop server did not start.\n${output}`)), 60_000);
    const capture = (chunk) => {
      output += chunk.toString();
      const match = output.match(/READY (\S+) (\S+)/);
      if (match) {
        clearTimeout(timer);
        electron = match[2];
        resolve(match[1]);
      }
    };
    child.stdout.on("data", capture);
    child.stderr.on("data", capture);
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`The desktop server exited (${code}).\n${output}`));
    });
  });

  if (!/^\d+\./.test(electron)) throw new Error(`The check did not run in Electron (${electron}).`);
  const client = new Client({ name: "desktop-server-check", version: "1" }, { versionNegotiation: { mode: "auto" } });
  await client.connect(new StreamableHTTPClientTransport(new URL("/mcp", url)));
  const { tools } = await client.listTools();
  await client.close();
  if (!tools.some((tool) => tool.name === "maket_doc")) throw new Error("The desktop server lists no maket_doc tool.");

  const sqliteLine = `[boot] Store: SQLite ${join(dataDir, "documents.db")}`;
  const serverLog = readFileSync(join(dataDir, "server.log"), "utf-8");
  if (!serverLog.includes(sqliteLine)) throw new Error(`The desktop server did not log "${sqliteLine}".`);
  if (serverLog.includes("[boot] Store: PostgreSQL")) throw new Error("The desktop server composed on PostgreSQL.");

  child.kill("SIGTERM");
  const [code] = await once(child, "exit");
  if (code !== 0) throw new Error(`The desktop server stopped with code ${code}.\n${output}`);
  child = undefined;
  if (existsSync(join(home, ".maket")) || readdirSync(home).length > 0)
    throw new Error(`The desktop server wrote in its home directory: ${readdirSync(home).join(", ")}`);
  process.stdout.write(
    `[desktop-server-check] ok — Electron ${electron} Node runtime, SQLite Store, ${tools.length} tools, clean stop, nothing under the home directory\n`,
  );
} finally {
  if (child && child.exitCode === null) child.kill("SIGKILL");
  rmSync(scratch, { recursive: true, force: true });
}
