import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		// The git tests run real `git init`, `worktree add` and `push`, which take 5 to 10 seconds
		// each when `pnpm check` runs every package at once. Setting only the test timeout left the
		// `beforeEach`/`beforeAll` hooks at Vitest's 10 s default, so one setup hook failed per run.
		testTimeout: 30_000,
		hookTimeout: 30_000,
	},
});
