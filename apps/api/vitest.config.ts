import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		globalSetup: ["./test/global-setup.ts"],
		// Pulling the Postgres image on a cold CI runner can take a while.
		hookTimeout: 120_000,
		testTimeout: 30_000,
		// Auth and audit tests count rows in one shared database; running files one at a time
		// keeps those counts exact.
		fileParallelism: false,
	},
});
