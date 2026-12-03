import { homedir } from "node:os";
import { posix } from "node:path";

/** Where `enrol` writes and `scripts/worker-wsl.sh` reads. Outside any repo, so it is never committed. */
export const DEFAULT_ENV_FILE = posix.join(homedir(), ".factory/worker.env");

/**
 * The launcher parses this file line by line and never `source`s it, so a value can hold no
 * newline or shell syntax. Values here come from our own enrolment, but the check keeps a typo
 * in `--repo` from producing a file that means something else.
 */
const SAFE_VALUE = /^[A-Za-z0-9_@%+=:,./~-]+$/;

export function renderWorkerEnv(values: {
	apiUrl: string;
	token: string;
	repoDir: string;
}): string {
	const lines = [
		["FACTORY_API_URL", values.apiUrl],
		["FACTORY_WORKER_TOKEN", values.token],
		["FACTORY_REPO_DIR", values.repoDir],
	] as const;
	for (const [name, value] of lines) {
		if (!SAFE_VALUE.test(value)) throw new Error(`${name} has characters the env file cannot hold`);
	}
	return `${lines.map(([name, value]) => `${name}=${value}`).join("\n")}\n`;
}
