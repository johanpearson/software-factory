import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
	plugins: [react()],
	// Playwright specs in e2e/ run under `pnpm e2e`, not Vitest.
	test: { include: ["src/**/*.test.{ts,tsx}"] },
	server: {
		host: "127.0.0.1",
		port: 5173,
		proxy: {
			"/api": {
				target: "http://127.0.0.1:4000",
				rewrite: (path) => path.replace(/^\/api/, ""),
			},
		},
	},
});
