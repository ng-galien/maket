import { coverageConfigDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      "packages/server",
      "packages/client",
      "packages/shared",
      "packages/store-sqlite",
      "packages/stdio-bridge",
      "packages/runtime",
      "packages/agent-setup",
      "packages/desktop",
      "scripts",
    ],
    coverage: {
      provider: "v8",
      reporter: ["text", "html", "clover", "json-summary"],
      // The PostgreSQL adapter is exercised only by npm run test:postgres, on a
      // throwaway instance; this run loads it through the server composition
      // without running it.
      exclude: [...coverageConfigDefaults.exclude, "packages/store-postgres/**"],
      thresholds: {
        statements: 78,
        branches: 63,
        functions: 80,
        lines: 80,
      },
    },
  },
});
