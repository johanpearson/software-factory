import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		// The files share one database and one job queue. leasing.test.ts leases whatever job is
		// next, including other files' steps, which made them flaky (#34). Serial files cannot collide.
		fileParallelism: false,
		globalSetup: ["./test/global-setup.ts"],
		// Pulling the Postgres image on a cold CI runner can take a while.
		hookTimeout: 120_000,
		testTimeout: 30_000,
	},
});
