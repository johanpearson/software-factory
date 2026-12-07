// Helpers shared by the setup scripts (bootstrap, doctor, db-reset).
//
// These scripts are Node, not bash: on Windows the `bash` on the PATH is usually WSL's, which
// runs commands without this checkout's Windows tools and credentials.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const root = fileURLToPath(new URL("..", import.meta.url));
export const wslDistro = process.env.FACTORY_WSL_DISTRO ?? "Ubuntu-22.04";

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

/** True if a file exists in the WSL home, where the worker keeps its enrolment. */
export function wslHomeHas(relativePath) {
	const result = spawnSync(
		"wsl.exe",
		["-d", wslDistro, "--", "sh", "-c", `test -f "$HOME/${relativePath}"`],
		{ stdio: "ignore" },
	);
	return result.status === 0;
}

export const homeHas = (relativePath) => existsSync(join(homedir(), relativePath));
