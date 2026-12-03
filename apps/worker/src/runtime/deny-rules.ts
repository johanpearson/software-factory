// One list of paths a session must never read, expanded into both enforcement layers:
//  - `sandbox.filesystem.denyRead` hides the path from commands (the filesystem enforces it);
//  - `Read(//path/**)` permission rules refuse the tool call before it runs.
// Deriving both from one list stops them drifting apart (spike 2026-12-02).
import { posix } from "node:path";

export interface DenyListInput {
	/** The worker user's home directory. */
	home: string;
	/** Other agents' worktrees and the worker's own state; never the session's own cwd. */
	otherPaths: readonly string[];
}

export interface ReadDenyRules {
	/** For `sandbox.filesystem.denyRead`. */
	sandboxDenyRead: string[];
	/** For `permissions.deny`. */
	permissionDeny: string[];
}

// Home-directory secrets. `.claude` is not listed whole: the session needs its own settings,
// but not the login credentials.
const HOME_SECRETS = [
	".ssh",
	".azure",
	".aws",
	".gnupg",
	".config/gh",
	".claude/.credentials.json",
	".git-credentials",
	".npmrc",
	".netrc",
] as const;

function requireAbsolute(path: string): string {
	if (!posix.isAbsolute(path)) throw new Error(`deny-list path must be absolute: ${path}`);
	return posix.normalize(path);
}

export function buildReadDenyRules(input: DenyListInput): ReadDenyRules {
	const home = requireAbsolute(input.home);
	const paths = [
		...HOME_SECRETS.map((p) => posix.join(home, p)),
		...input.otherPaths.map(requireAbsolute),
	];
	const unique = [...new Set(paths)];
	return {
		sandboxDenyRead: unique,
		// A leading `/` plus the absolute path gives the `//` prefix. The bare path covers files and
		// the directory itself; `/**` covers what is inside.
		permissionDeny: unique.flatMap((p) => [`Read(/${p})`, `Read(/${p}/**)`]),
	};
}
