import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		globalSetup: ["./test/global-setup.ts"],
		// Pulling the Postgres image on a cold CI runner can take a while.
		hookTimeout: 120_000,
		testTimeout: 30_000,
	},
});
