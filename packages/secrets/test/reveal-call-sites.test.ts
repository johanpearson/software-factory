import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const root = fileURLToPath(new URL("../../..", import.meta.url));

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
	"apps/worker/src/runtime/publish-artefacts.ts", // Basic auth header for `git push`, in the git child only
	"apps/worker/src/runtime/pull-request.ts", // Bearer header for the pull request calls, api.github.com only
	"packages/db/src/migrate-cli.ts", // owner connection string and app role password
];

function* sourceFiles(dir: string): Generator<string> {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (entry.name === "node_modules" || entry.name === "dist") continue;
		const path = join(dir, entry.name);
		if (entry.isDirectory()) yield* sourceFiles(path);
		else if (/\.ts$/.test(entry.name) && !/\.test\.ts$/.test(entry.name)) yield path;
	}
}

it("reveal is called only from the listed files", () => {
	const users: string[] = [];
	for (const group of ["apps", "packages"]) {
		for (const pkg of readdirSync(join(root, group))) {
			if (group === "packages" && pkg === "secrets") continue;
			for (const file of sourceFiles(join(root, group, pkg))) {
				if (/\breveal\(/.test(readFileSync(file, "utf8"))) users.push(relative(root, file));
			}
		}
	}
	expect(users.map((p) => p.replaceAll("\\", "/")).sort()).toEqual([...ALLOWED].sort());
});
