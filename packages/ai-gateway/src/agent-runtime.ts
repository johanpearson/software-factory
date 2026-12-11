// How the factory runs one agent session, whatever runs it (CLAUDE.md: providers only behind four
// interfaces). Workflows, roles and the worker's job loop see this; only an adapter sees a
// provider SDK. ADR 0014 leaves one adapter: claude-code/subscription.
import { RuntimeProfile, type UsageReport, type WorkerEvent } from "@factory/contracts";
import type { ModelChoice } from "./model-router.ts";

/** The runtime profiles, defined in contracts so the job lease can carry one (#203). */
export const RUNTIME_PROFILES = RuntimeProfile.options;
export type RuntimeProfileId = RuntimeProfile;

/** Where the session works, which a tool grant may use to scope its rules. */
export interface WorkspaceContext {
	/** Absolute path of the job's worktree, which is also the session's working directory. */
	cwd: string;
	runId: string;
	/** The files the step declares in `produces`, relative to `cwd`. */
	declaredPaths: readonly string[];
}

/** What the session may touch: the tools that exist, and the subset that needs no approval. */
export interface ToolGrant {
	/** Names the grant in errors and logs. */
	readonly name: string;
	readonly tools: readonly string[];
	/** Domains commands may reach. Empty means no network from commands. */
	readonly allowedDomains: readonly string[];
	/** Rules for tool calls that skip the approver. */
	allow(ctx: WorkspaceContext): string[];
}

/** The approver's answer for one tool call. */
export type ToolDecision =
	| { behavior: "allow"; updatedInput: Record<string, unknown> }
	| { behavior: "deny"; message: string };

/** Decides a tool call the grant does not pre-approve. Every failure must deny. */
export type ToolApprover = (
	toolName: string,
	input: Record<string, unknown>,
	options: { signal: AbortSignal },
) => Promise<ToolDecision>;

/** One session: what to do, with which model, and inside which limits. */
export interface AgentSessionRequest {
	prompt: string;
	role: string;
	/** The profile and model the API routed the step to. */
	execution: ModelChoice;
	/** Added to the runtime's own system prompt. */
	rolePrompt: string;
	maxTurns: number;
	workspace: WorkspaceContext & {
		/** Paths outside the workspace that must stay unreadable: other worktrees, worker state. */
		otherPaths: readonly string[];
	};
	tools: ToolGrant;
	approveTool: ToolApprover;
}

/** What the session reports into, and how the caller stops it. */
export interface SessionIO {
	signal: AbortSignal;
	emit(event: WorkerEvent): void | Promise<void>;
	/** Called once with the tools the session really has, and those of the grant it lacks. */
	onInit?(info: { tools: readonly string[]; missing: readonly string[] }): void;
}

/** How one session ended. The caller maps it to a job result. */
export type SessionOutcome =
	| { kind: "completed"; result: string; usage: UsageReport }
	// The plan's usage limit was hit. The job is paused and requeued, not failed (10 §4).
	| { kind: "usage_limit"; resetsAt?: Date; usage: UsageReport }
	| { kind: "failed"; error: string; usage: UsageReport };

export interface AgentRuntime {
	readonly profile: RuntimeProfileId;
	/**
	 * Runs the session to its end. It throws when the session breaks policy, such as exposing a
	 * tool outside the grant; every other ending is an outcome.
	 */
	run(request: AgentSessionRequest, io: SessionIO): Promise<SessionOutcome>;
}
