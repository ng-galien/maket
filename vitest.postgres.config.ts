import { defineConfig } from "vitest/config";

// The tests that need PostgreSQL, run by `npm run test:postgres` on a
// throwaway instance; the default run (vitest.config.ts) never includes them.
export default defineConfig({
  test: {
    projects: ["packages/store-postgres/vitest.config.ts", "packages/server/vitest.postgres.config.ts"],
  },
});
