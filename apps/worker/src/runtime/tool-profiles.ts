// Tool profiles (09 §2): what a session may touch. `tools` decides which tools exist at all;
// `allow` pre-approves a subset. Everything else that exists goes through `canUseTool` and,
// later, the approvals inbox. Listing `tools` explicitly matters: with the default tool set the
// Agent tool can wrap other tools without reaching the callback (spike 2026-12-02).
import { z } from "zod";

export const ToolProfileName = z.enum(["research", "author", "develop", "review"]);
export type ToolProfileName = z.infer<typeof ToolProfileName>;

export interface ProfileContext {
	/** Absolute path of the job's worktree, which is also the session's cwd. */
	cwd: string;
	runId: string;
	/**
	 * The files the step declares in `produces`, relative to `cwd`. Document roles may write
	 * exactly these without an approval (#90); a write anywhere else still goes to the inbox.
	 */
	declaredPaths: readonly string[];
}

export interface ToolProfile {
	name: ToolProfileName;
	tools: readonly string[];
	/** Domains the sandbox lets Bash reach. Empty means no network from commands. */
	allowedDomains: readonly string[];
	/** Permission rules that skip the callback. */
	allow(ctx: ProfileContext): string[];
}

// `//` marks an absolute path in permission rules; a single slash is relative to the settings
// file, so the rule would silently match nothing (spike 2026-12-02).
const editRule = (absGlob: string) => `Edit(/${absGlob})`;

const READ_ONLY = ["Read", "Glob", "Grep"] as const;

export const TOOL_PROFILES: Readonly<Record<ToolProfileName, ToolProfile>> = {
	research: {
		name: "research",
		tools: [...READ_ONLY, "WebSearch", "WebFetch", "Write"],
		allowedDomains: [],
		allow: ({ cwd, declaredPaths }) => [
			...READ_ONLY,
			"WebSearch",
			"WebFetch",
			...declaredPaths.map((p) => editRule(`${cwd}/${p}`)),
		],
	},
	author: {
		name: "author",
		tools: [...READ_ONLY, "Write", "Edit"],
		allowedDomains: [],
		allow: ({ cwd, declaredPaths }) => [
			...READ_ONLY,
			...declaredPaths.map((p) => editRule(`${cwd}/${p}`)),
		],
	},
	develop: {
		name: "develop",
		tools: [...READ_ONLY, "Write", "Edit", "Bash"],
		allowedDomains: ["registry.npmjs.org", "github.com"],
		allow: ({ cwd }) => [
			...READ_ONLY,
			editRule(`${cwd}/**`),
			"Bash(pnpm install:*)",
			"Bash(pnpm test:*)",
			"Bash(pnpm check:*)",
			"Bash(pnpm build:*)",
			"Bash(git status:*)",
			"Bash(git diff:*)",
			"Bash(git add:*)",
			"Bash(git commit:*)",
		],
	},
	review: {
		name: "review",
		tools: [...READ_ONLY, "Bash"],
		allowedDomains: [],
		allow: () => [
			...READ_ONLY,
			"Bash(pnpm test:*)",
			"Bash(pnpm check:*)",
			"Bash(git diff:*)",
			"Bash(git log:*)",
		],
	},
};
