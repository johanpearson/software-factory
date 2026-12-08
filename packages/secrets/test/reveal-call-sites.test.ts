import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { expect, it } from "vitest";
import { filesOutsideSecrets, repoRoot } from "./repo-files.ts";

/**
 * Every non-test file allowed to call `reveal`. Adding a file here is the review point: say
 * why that code needs the plain string, and call `reveal` at the last moment.
 */
const ALLOWED = [
	"apps/api/src/seed-demo.ts", // database connection string
	"apps/api/src/server.ts", // database URL, operator credential checks, GitHub API header
	"apps/api/src/worker-code.ts", // database connection string
	"apps/worker/src/github-token-check.ts", // Bearer header for the startup check, api.github.com only
	"apps/worker/src/main.ts", // bearer token for the API client
	"apps/worker/src/runtime/git-runner.ts", // Basic auth header for `git push` and `git fetch`, in the git child only
	"apps/worker/src/runtime/github-api.ts", // Bearer header for the GitHub calls (pull requests, merge), api.github.com only
	"packages/db/src/migrate-cli.ts", // owner connection string and app role password
];

it("reveal is called only from the listed files", () => {
	const users: string[] = [];
	const isSource = (name: string) => name.endsWith(".ts") && !name.endsWith(".test.ts");
	for (const file of filesOutsideSecrets(isSource)) {
		if (/\breveal\(/.test(readFileSync(file, "utf8"))) users.push(relative(repoRoot, file));
	}
	expect(users.map((p) => p.replaceAll("\\", "/")).sort()).toEqual([...ALLOWED].sort());
});
