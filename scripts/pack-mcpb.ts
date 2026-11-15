#!/usr/bin/env node
// ============================================================
// PACK-MCPB — Package Maket as a Node.js .mcpb bundle
// ============================================================
//
// Usage:
//   node scripts/pack-mcpb.ts              # production bundle
//   node scripts/pack-mcpb.ts --dev        # dev mode (licence bypass)
//
// Prerequisites:
//   - Install mcpb CLI: npm install -g @anthropic-ai/mcpb
//
// Output: dist/maket.mcpb
// ============================================================

import { execSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");
const DIST = join(ROOT, "dist");

function log(msg: string) {
  console.log(`[pack] ${msg}`);
}

function checkMcpbCli(): void {
  try {
    execSync("mcpb --version", { stdio: "pipe" });
  } catch {
    console.error("[pack] ERROR: mcpb CLI not found.");
    console.error("[pack] Install it with: npm install -g @anthropic-ai/mcpb");
    process.exit(1);
  }
}

// Keep in sync with packages/server/package.json `dependencies`.
// Native modules and heavy runtime deps stay external — bundled into staging
// via `npm install --omit=dev`.
const EXTERNALS = [
  "@modelcontextprotocol/node",
  "@modelcontextprotocol/server",
  "@resvg/resvg-js",
  "awilix",
  "beautiful-mermaid",
  "express",
  "jimp",
  "linkedom",
  "puppeteer",
  "ws",
  "zod",
];

function pack(dev: boolean): void {
  const stagingDir = join(DIST, ".mcpb-staging");
  const outputFile = join(DIST, dev ? "maket-dev.mcpb" : "maket.mcpb");

  try {
    if (existsSync(stagingDir)) rmSync(stagingDir, { recursive: true, force: true });
    mkdirSync(stagingDir, { recursive: true });

    log("Building client...");
    execSync("npm run build:client", { cwd: ROOT, stdio: "inherit" });

    log("Bundling stdio-bridge → index.js...");
    execSync(
      `npx esbuild packages/stdio-bridge/src/index.ts --bundle --platform=node --format=esm --outfile="${join(stagingDir, "index.js")}"`,
      { cwd: ROOT, stdio: "inherit" },
    );

    log("Bundling server → server.js...");
    const externalFlags = EXTERNALS.map((e) => `--external:${e}`).join(" ");
    execSync(
      `npx esbuild packages/server/index.ts --bundle --platform=node --format=esm --outfile="${join(stagingDir, "server.js")}" ${externalFlags}`,
      { cwd: ROOT, stdio: "inherit" },
    );

    log("Installing production dependencies...");
    const rootPkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf-8"));
    const serverPkg = JSON.parse(readFileSync(join(ROOT, "packages/server/package.json"), "utf-8"));
    const serverDeps = Object.fromEntries(
      Object.entries(serverPkg.dependencies ?? {}).filter(([name]) => !name.startsWith("@maket/")),
    );
    const stagingPkg = {
      name: "maket",
      version: rootPkg.version,
      type: "module",
      dependencies: serverDeps,
    };
    writeFileSync(join(stagingDir, "package.json"), JSON.stringify(stagingPkg, null, 2));
    execSync("npm install --omit=dev", { cwd: stagingDir, stdio: "inherit" });

    log("Copying assets...");
    cpSync(join(ROOT, "public"), join(stagingDir, "public"), { recursive: true });

    const baseManifest = JSON.parse(readFileSync(join(ROOT, "manifest.json"), "utf-8"));
    baseManifest.version = rootPkg.version;

    if (dev) {
      delete baseManifest.user_config;
      baseManifest.name = "maket-dev";
      baseManifest.display_name = "Maket (DEV)";
    }

    writeFileSync(join(stagingDir, "manifest.json"), JSON.stringify(baseManifest, null, 2));

    if (existsSync(outputFile)) rmSync(outputFile);

    log("Packing .mcpb...");
    execSync(`mcpb pack "${stagingDir}" "${outputFile}"`, { cwd: ROOT, stdio: "inherit" });

    const size = (statSync(outputFile).size / (1024 * 1024)).toFixed(1);
    log(`→ ${outputFile} (${size} MB)`);
  } finally {
    if (existsSync(stagingDir)) rmSync(stagingDir, { recursive: true, force: true });
  }
}

// ---- Main ----
checkMcpbCli();

const dev = process.argv.includes("--dev");
if (dev) log("Dev mode: licence bypass enabled");

pack(dev);
log("Done!");
