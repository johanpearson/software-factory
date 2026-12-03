import { defineConfig } from "@playwright/test";

// Starts the real API (throwaway Postgres, seeded run) and the dashboard. Needs Docker.
export default defineConfig({
	testDir: "e2e",
	// One login per run: a TOTP code is single-use, so tests must not log in in parallel.
	workers: 1,
	fullyParallel: false,
	retries: 0,
	reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
	use: { baseURL: "http://127.0.0.1:5173", trace: "retain-on-failure" },
	webServer: [
		{
			command: "pnpm --filter @factory/api exec tsx test/e2e-server.ts",
			url: "http://127.0.0.1:4000/health",
			timeout: 120_000,
			reuseExistingServer: false,
			gracefulShutdown: { signal: "SIGTERM", timeout: 15_000 },
		},
		{
			command: "pnpm exec vite",
			url: "http://127.0.0.1:5173",
			reuseExistingServer: false,
		},
	],
});
