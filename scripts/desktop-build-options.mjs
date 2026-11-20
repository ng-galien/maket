/**
 * esbuild options of the desktop main process bundle, shared by
 * scripts/desktop.mjs and scripts/check-desktop-server.mjs. `pg-native` is
 * loaded by the bundled PostgreSQL driver only on demand, which the desktop
 * never makes.
 */
export const DESKTOP_MAIN_BUILD = {
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external: ["electron", "@resvg/resvg-js-*", "pg-native"],
  banner: {
    js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);',
  },
};
