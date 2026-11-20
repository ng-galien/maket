import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		name: "server-postgres",
		root: import.meta.dirname,
		include: ["src/**/*.postgres.test.ts"],
		exclude: ["**/node_modules/**", "**/dist/**"],
		environment: "node",
		setupFiles: ["./tests/setup.ts"],
		globalSetup: ["./tests/postgres-setup.ts"],
		fileParallelism: false,
		testTimeout: 30000,
		hookTimeout: 30000,
	},
});
