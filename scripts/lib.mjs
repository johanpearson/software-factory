// Helpers shared by the setup scripts (bootstrap, doctor, db-reset).
//
// These scripts are Node, not bash: on Windows the `bash` on the PATH is usually WSL's, which
// runs commands without this checkout's Windows tools and credentials.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const root = fileURLToPath(new URL("..", import.meta.url));

/** Runs a fixed command line through the shell, so `pnpm` (a .cmd on Windows) resolves. */
export function sh(commandLine, { quiet = false } = {}) {
	return spawnSync(commandLine, {
		cwd: root,
		shell: true,
		encoding: "utf8",
		stdio: quiet ? "pipe" : "inherit",
	});
}

/** The lines of `.env`, or an empty list when the file is missing. */
export function envLines() {
	const path = join(root, ".env");
	return existsSync(path) ? readFileSync(path, "utf8").split(/\r?\n/) : [];
}

/** The last value for `name` in `.env` (as dotenv resolves duplicates), with quotes removed. */
export function envValue(name) {
	const prefix = `${name}=`;
	const line = envLines()
		.filter((l) => l.startsWith(prefix))
		.at(-1);
	return line?.slice(prefix.length).replace(/^["']|["']$/g, "");
}
