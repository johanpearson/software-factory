import { readdirSync } from "node:fs";
import { posix } from "node:path";
import type { AgentRuntime, RoleSetup, SessionOutcome } from "@factory/ai-gateway";
import type { AgentTaskStep, Execution, JobLease } from "@factory/contracts";
import type { Logger } from "@factory/secrets";
import type { WorkerApi } from "../api-client.ts";
import { createApprovalGate } from "./approval-gate.ts";
import type { EventSink } from "./event-sink.ts";
import { buildPrompt } from "./prompt.ts";
import type { ToolProfile } from "./tool-profiles.ts";

export type ExpandedStep = ReturnType<typeof AgentTaskStep.parse>;

/** What starting a session needs from the worker. */
export interface AgentDeps {
	api: WorkerApi;
	/** Runs the session; the worker never calls a provider SDK itself. */
	runtime: AgentRuntime;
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
	/** The lease's routed profile and model, checked against this worker's runtime (#203). */
	execution: Execution;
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
	return deps.runtime.run(
		{
			prompt: buildPrompt(step, lease.runContext),
			role: step.role,
			execution: work.execution,
			rolePrompt: setup.prompt,
			maxTurns: deps.maxTurns ?? 40,
			workspace: {
				cwd: worktree.path,
				runId: lease.runId,
				declaredPaths: step.produces.map((p) => p.path),
				otherPaths: others,
			},
			tools: profile,
			approveTool: createApprovalGate({
				api: deps.api,
				stepRunId: lease.stepRunId,
				pollMs: deps.approvalPollMs,
			}),
		},
		{
			signal: run.signal,
			emit: (event) => run.sink.push(event),
			onInit: ({ tools, missing }) => {
				run.log.info({ tools }, "session tools");
				if (missing.length > 0) run.log.warn({ missing }, "session lacks tools its profile grants");
			},
		},
	);
}

/** The directories under `root`, or none when it does not exist yet. */
export const listDirs = (root: string) => {
	try {
		return readdirSync(root).map((name) => posix.join(root, name));
	} catch {
		return [];
	}
};
