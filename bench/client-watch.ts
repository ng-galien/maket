// Vite build of the client into MAKET_PUBLIC_DIR, once (--once) or in watch mode until stdin closes.

import path from "node:path";
import { build } from "vite";

const outDir = path.resolve(process.env.MAKET_PUBLIC_DIR ?? ".ctb-maket/public");
const once = process.argv.includes("--once");

await build({
  root: path.resolve("packages/client"),
  configFile: path.resolve("packages/client/vite.config.ts"),
  logLevel: "warn",
  build: { outDir, emptyOutDir: true, watch: once ? null : {} },
});

if (!once) {
  process.stdin.on("end", () => process.exit(0));
  process.stdin.resume();
}
