// Builds the client for the bench into MAKET_PUBLIC_DIR with source maps, then rebuilds it on every change.
// The watcher reads its stdin from this process: it exits as soon as the server process ends, however it ends.

import { spawn, spawnSync } from "node:child_process";
import path from "node:path";

const outDir = process.env.MAKET_PUBLIC_DIR;

if (outDir) {
  const watch = path.resolve("bench/client-watch.ts");
  const env = { ...process.env, E2E_COVERAGE: "1" };
  const first = spawnSync(process.execPath, [watch, "--once"], {
    env,
    stdio: "inherit",
  });
  if (first.status !== 0) throw new Error("client build failed");
  const watcher = spawn(process.execPath, [watch], {
    env,
    stdio: ["pipe", "inherit", "inherit"],
  });
  watcher.unref();
  process.on("exit", () => watcher.kill());
}
