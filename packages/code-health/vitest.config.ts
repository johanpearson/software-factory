import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		// git.test.ts runs real git commands, which exceed Vitest's 5 s default when `pnpm check`
		// runs every package at once (#120).
		testTimeout: 30_000,
		hookTimeout: 30_000,
	},
});
