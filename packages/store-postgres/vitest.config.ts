import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		name: "store-postgres",
		root: import.meta.dirname,
		include: ["src/**/*.test.ts"],
		exclude: ["**/node_modules/**"],
		environment: "node",
		globalSetup: ["src/test-instance-setup.ts"],
		fileParallelism: false,
		testTimeout: 20000,
		hookTimeout: 30000,
	},
});
