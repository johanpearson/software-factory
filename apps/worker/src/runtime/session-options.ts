import { posix } from "node:path";
import type { CanUseTool, Options } from "@anthropic-ai/claude-agent-sdk";
import { buildSessionEnv } from "../subscription-guard.ts";
import { buildReadDenyRules } from "./deny-rules.ts";
import type { ToolProfile } from "./tool-profiles.ts";

export interface SessionOptionsInput {
	profile: ToolProfile;
	runId: string;
	/** The job's worktree. */
	cwd: string;
	workerEnv: NodeJS.ProcessEnv;
	/** Paths outside the worktree that stay unreadable: sibling worktrees, worker state. */
	otherPaths: readonly string[];
	model: string;
	maxTurns: number;
	canUseTool: CanUseTool;
	signal?: AbortSignal;
}

/**
 * The only place session options are assembled. The sandbox is mandatory (ADR 0008): if it
 * cannot start, the session fails instead of running commands unsandboxed.
 */
export function buildSessionOptions(input: SessionOptionsInput): Options {
	const env = buildSessionEnv(input.workerEnv);
	const home = env.HOME;
	if (!home) throw new Error("HOME must be set for the worker; cannot build the read-deny list");

	const deny = buildReadDenyRules({
		home,
		otherPaths: input.otherPaths.filter((p) => !isInside(input.cwd, p)),
	});
	const abort = new AbortController();
	input.signal?.addEventListener("abort", () => abort.abort(), { once: true });

	return {
		cwd: input.cwd,
		env,
		model: input.model,
		maxTurns: input.maxTurns,
		// Project and user settings must not widen what the factory granted.
		settingSources: [],
		tools: [...input.profile.tools],
		allowedTools: input.profile.allow({ cwd: input.cwd, runId: input.runId }),
		canUseTool: input.canUseTool,
		abortController: abort,
		sandbox: {
			enabled: true,
			failIfUnavailable: true,
			allowUnsandboxedCommands: false,
			network: { allowedDomains: [...input.profile.allowedDomains] },
			filesystem: { denyRead: deny.sandboxDenyRead },
		},
		settings: { permissions: { deny: deny.permissionDeny } },
	};
}

function isInside(parent: string, child: string): boolean {
	const rel = posix.relative(parent, child);
	return rel === "" || (!rel.startsWith("..") && !posix.isAbsolute(rel));
}
