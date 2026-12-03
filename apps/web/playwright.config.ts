import { defineConfig } from "@playwright/test";

// Starts the real API (throwaway Postgres, seeded run) and the dashboard. Needs Docker.
// The ports default to the dev ports. Set E2E_API_PORT and E2E_WEB_PORT to run next to a dev stack.
const apiPort = process.env.E2E_API_PORT ?? "4000";
const webPort = process.env.E2E_WEB_PORT ?? "5173";

export default defineConfig({
	testDir: "e2e",
	// One login per run: a TOTP code is single-use, so tests must not log in in parallel.
	workers: 1,
	fullyParallel: false,
	retries: 0,
	reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
	use: { baseURL: `http://127.0.0.1:${webPort}`, trace: "retain-on-failure" },
	webServer: [
		{
			command: "pnpm --filter @factory/api exec tsx test/e2e-server.ts",
			url: `http://127.0.0.1:${apiPort}/health`,
			timeout: 120_000,
			reuseExistingServer: false,
			gracefulShutdown: { signal: "SIGTERM", timeout: 15_000 },
			env: { E2E_API_PORT: apiPort },
		},
		{
			// --bypass-lock lets the e2e server run next to a dev server started from the same project.
			command: `pnpm exec vite --port ${webPort} --strictPort --bypass-lock`,
			url: `http://127.0.0.1:${webPort}`,
			reuseExistingServer: false,
			env: { E2E_API_PORT: apiPort },
		},
	],
});
