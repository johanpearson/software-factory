import { readdirSync } from "node:fs";
import { posix } from "node:path";
import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { AgentTaskStep, JobLease } from "@factory/contracts";
import type { Logger } from "@factory/secrets";
import type { WorkerApi } from "../api-client.ts";
import { createApprovalGate } from "./approval-gate.ts";
import type { EventSink } from "./event-sink.ts";
import { buildPrompt } from "./prompt.ts";
import type { RoleSetup } from "./role-files.ts";
import { runSession, type SessionOutcome } from "./run-session.ts";
import { buildSessionOptions } from "./session-options.ts";
import type { ToolProfile } from "./tool-profiles.ts";

export type ExpandedStep = ReturnType<typeof AgentTaskStep.parse>;

/** What starting a session needs from the worker. */
export interface AgentDeps {
	api: WorkerApi;
	/** The SDK's `query()`, injected so tests need no real session. */
	startSession(input: { prompt: string; options: Options }): AsyncIterable<SDKMessage>;
	workerEnv: NodeJS.ProcessEnv;
	workspacesRoot: string;
	/** Overridable for tests. */
	listWorkspaces?: (root: string) => string[];
	approvalPollMs?: number;
	maxTurns?: number;
}

/** The step to run, with the role's setup and the worktree it runs in. */
export interface AgentWork {
	step: ExpandedStep;
	setup: RoleSetup;
	profile: ToolProfile;
	worktree: { path: string };
}

/** What the session reports into, and how it is stopped. */
export interface AgentRun {
	signal: AbortSignal;
	sink: EventSink;
	log: Logger;
}

/** Runs one agent session in the step's worktree and returns how it ended. */
export async function runAgent(
	lease: JobLease,
	deps: AgentDeps,
	work: AgentWork,
	run: AgentRun,
): Promise<SessionOutcome> {
	const { step, setup, profile, worktree } = work;
	const others = (deps.listWorkspaces ?? listDirs)(deps.workspacesRoot).filter(
		(p) => p !== worktree.path,
	);
	const options = buildSessionOptions({
		profile,
		runId: lease.runId,
		declaredPaths: step.produces.map((p) => p.path),
		cwd: worktree.path,
		workerEnv: deps.workerEnv,
		otherPaths: others,
		model: setup.model,
		rolePrompt: setup.prompt,
		maxTurns: deps.maxTurns ?? 40,
		canUseTool: createApprovalGate({
			api: deps.api,
			stepRunId: lease.stepRunId,
			pollMs: deps.approvalPollMs,
		}),
		signal: run.signal,
	});
	return runSession({
		stream: deps.startSession({ prompt: buildPrompt(step, lease.runContext), options }),
		profile,
		role: step.role,
		emit: (event) => run.sink.push(event),
		onInit: ({ tools, missing }) => {
			run.log.info({ tools }, "session tools");
			if (missing.length > 0) run.log.warn({ missing }, "session lacks tools its profile grants");
		},
	});
}

/** The directories under `root`, or none when it does not exist yet. */
export const listDirs = (root: string) => {
	try {
		return readdirSync(root).map((name) => posix.join(root, name));
	} catch {
		return [];
	}
};
