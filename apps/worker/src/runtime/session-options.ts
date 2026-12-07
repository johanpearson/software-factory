import { posix } from "node:path";
import type { CanUseTool, Options } from "@anthropic-ai/claude-agent-sdk";
import { buildSessionEnv } from "../subscription-guard.ts";
import { buildReadDenyRules } from "./deny-rules.ts";
import type { ToolProfile } from "./tool-profiles.ts";

export interface SessionOptionsInput {
	profile: ToolProfile;
	runId: string;
	/** The step's `produces` paths; see ProfileContext. */
	declaredPaths: readonly string[];
	/** The job's worktree. */
	cwd: string;
	workerEnv: NodeJS.ProcessEnv;
	/** Paths outside the worktree that stay unreadable: sibling worktrees, worker state. */
	otherPaths: readonly string[];
	model: string;
	/** The role's prompt, appended to Claude Code's own system prompt. */
	rolePrompt: string;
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
		systemPrompt: { type: "preset", preset: "claude_code", append: input.rolePrompt },
		maxTurns: input.maxTurns,
		// Project and user settings must not widen what the factory granted.
		settingSources: [],
		// Only the tools in the profile. MCP servers and account connectors are not part of any
		// profile, so none may load (see `settings` below).
		strictMcpConfig: true,
		tools: [...input.profile.tools],
		allowedTools: input.profile.allow({
			cwd: input.cwd,
			runId: input.runId,
			declaredPaths: input.declaredPaths,
		}),
		canUseTool: input.canUseTool,
		abortController: abort,
		sandbox: {
			enabled: true,
			failIfUnavailable: true,
			allowUnsandboxedCommands: false,
			network: { allowedDomains: [...input.profile.allowedDomains] },
			filesystem: { denyRead: deny.sandboxDenyRead },
		},
		settings: {
			permissions: { deny: deny.permissionDeny },
			// A subscription login brings the account's claude.ai connectors (Docs, Drive...) into
			// every session, and `settingSources: []` does not stop that. Found in the Phase 1a demo
			// run, where the init-tools check refused the session.
			disableClaudeAiConnectors: true,
		},
	};
}

function isInside(parent: string, child: string): boolean {
	const rel = posix.relative(parent, child);
	return rel === "" || (!rel.startsWith("..") && !posix.isAbsolute(rel));
}
