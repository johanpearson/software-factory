import type { RoleRegistry } from "@factory/ai-gateway";
import {
	AgentTaskStep,
	expandStep,
	type JobLease,
	type JobResult,
	StepVariableError,
} from "@factory/contracts";
import type { Logger } from "@factory/secrets";
import { LeaseLostError } from "../api-client.ts";
import type { BaseRefresher } from "./base-branch.ts";
import { EventSink } from "./event-sink.ts";
import { ToolPolicyError } from "./init-tools.ts";
import type { KeyedLock } from "./keyed-lock.ts";
import type { PullClient } from "./merge-pull.ts";
import { missingArtefacts } from "./produces.ts";
import type { ArtefactPublisher } from "./publish-artefacts.ts";
import { publishStep } from "./publish-step.ts";
import { routedExecution } from "./routed-execution.ts";
import { type AgentDeps, type AgentWork, type ExpandedStep, runAgent } from "./run-agent.ts";
import { runMerge } from "./run-merge.ts";
import { failed, toResult } from "./session-result.ts";
import { TOOL_PROFILES } from "./tool-profiles.ts";
import { ensureWorktree } from "./worktree.ts";

export interface RunJobDeps extends AgentDeps {
	/** Loaded from `ai/roles/` at startup. */
	roles: RoleRegistry;
	repoDir: string;
	log: Logger;
	/**
	 * Shared by every job in the process. Jobs of one run take turns, because they share its
	 * worktree, and worktree setup takes turns, because it changes the main checkout.
	 */
	lock: KeyedLock;
	/** Overridable for tests. */
	prepareWorktree?: typeof ensureWorktree;
	/**
	 * Commits and pushes the files a step declared. A step with `produces` and no publisher
	 * fails, because an approval could not bind to anything.
	 */
	publisher?: ArtefactPublisher;
	/** Merges a run's pull request for `merge` steps. Without it those steps fail. */
	pulls?: PullClient;
	/** Fetches the default branch so new run branches start from it. Without it they start at HEAD. */
	refreshBase?: BaseRefresher;
}

/** What the heartbeat learned while the session runs. */
interface JobControl {
	abort: AbortController;
	cancelled: boolean;
	leaseLost: boolean;
}

/** The pieces of one run that every stage of `execute` shares. */
interface RunHandles {
	control: JobControl;
	sink: EventSink;
	log: Logger;
}

/** Beats until cleared; a cancel request or a lost lease stops the session through `abort`. */
function startHeartbeat(lease: JobLease, deps: RunJobDeps, run: RunHandles) {
	const { control, log } = run;
	return setInterval(
		async () => {
			try {
				const { cancelRequested } = await deps.api.heartbeat(lease.stepRunId);
				if (cancelRequested) {
					control.cancelled = true;
					control.abort.abort();
				}
			} catch (err) {
				if (!(err instanceof LeaseLostError))
					return log.warn({ err }, "heartbeat failed; will retry");
				control.leaseLost = true;
				control.abort.abort();
			}
		},
		Math.max(1000, (lease.leaseSeconds * 1000) / 3),
	);
}

/** A thrown error becomes a result; a cancel that raced it wins, and a policy breach never retries. */
function resultFromError(err: unknown, run: RunHandles): JobResult {
	const { control, log } = run;
	if (err instanceof LeaseLostError) control.leaseLost = true;
	else log.error({ err }, "job failed");
	if (control.cancelled) return { status: "cancelled" };
	return failed(
		err instanceof Error ? err.message : String(err),
		!(err instanceof ToolPolicyError),
	);
}

/**
 * Runs one leased job to a result and reports it. It never throws for job-level problems: those
 * become `failed` results. It posts nothing after the API says the lease is lost, because the
 * step belongs to someone else by then.
 */
export async function runJob(lease: JobLease, deps: RunJobDeps): Promise<void> {
	const log = deps.log.child({ stepRunId: lease.stepRunId, runId: lease.runId });
	const control: JobControl = { abort: new AbortController(), cancelled: false, leaseLost: false };
	const sink = new EventSink((events) => deps.api.postEvents(lease.stepRunId, events));
	const run: RunHandles = { control, sink, log };
	const beat = startHeartbeat(lease, deps, run);

	let result: JobResult;
	try {
		// The heartbeat already runs, so a job waiting for its run's turn keeps its lease.
		result = await deps.lock.run(`run:${lease.runId}`, () =>
			executeUnlessStopped(lease, deps, run),
		);
		if (control.cancelled) result = { status: "cancelled" };
		await sink.flush();
	} catch (err) {
		result = resultFromError(err, run);
	} finally {
		clearInterval(beat);
	}

	if (control.leaseLost) {
		log.warn("lease lost; dropping the result");
		return;
	}
	try {
		const done = await deps.api.complete(lease.stepRunId, result);
		log.info({ status: result.status, applied: done.applied, reason: done.reason }, "job reported");
	} catch (err) {
		log.error({ err }, "could not report the job result");
	}
}

/** Everything that can be decided from the lease alone, before a worktree is made. */
function prepare(
	lease: JobLease,
	deps: RunJobDeps,
): Omit<AgentWork, "worktree"> | { result: JobResult } {
	const parsed = AgentTaskStep.safeParse(lease.step);
	if (!parsed.success)
		return { result: failed("the leased step is not a valid agent_task", false) };
	// From here on only the expanded step is used, so the prompt, the file check, the commit and
	// the pre-approved write rule all see the same paths.
	let step: ExpandedStep;
	try {
		step = expandStep(parsed.data, lease.runContext);
	} catch (err) {
		// The context does not change on a retry.
		if (err instanceof StepVariableError) return { result: failed(err.message, false) };
		throw err;
	}
	const setup = deps.roles.setupFor(step.role);
	if (!setup)
		return { result: failed(`no tool profile is defined for role "${step.role}"`, false) };
	const execution = routedExecution(lease, deps.runtime);
	if ("result" in execution) return execution;
	return { step, setup, profile: TOOL_PROFILES[setup.profile], execution };
}

/**
 * A cancel or a lost lease that came while the job waited for its turn has already fired the
 * abort, which a session started now would never hear, so the job stops here instead.
 */
function executeUnlessStopped(lease: JobLease, deps: RunJobDeps, run: RunHandles) {
	if (run.control.abort.signal.aborted) return Promise.resolve<JobResult>({ status: "cancelled" });
	return execute(lease, deps, run);
}

async function execute(lease: JobLease, deps: RunJobDeps, run: RunHandles): Promise<JobResult> {
	if ((lease.step as { type?: unknown }).type === "merge") return runMerge(lease, deps.pulls);
	const prepared = prepare(lease, deps);
	if ("result" in prepared) return prepared.result;
	const { step } = prepared;
	const { refreshBase } = deps;

	const worktree = await deps.lock.run("checkout", () =>
		(deps.prepareWorktree ?? ensureWorktree)({
			repoDir: deps.repoDir,
			workspacesRoot: deps.workspacesRoot,
			runId: lease.runId,
			base: refreshBase ? () => refreshBase(deps.repoDir) : undefined,
		}),
	);
	const agentRun = { signal: run.control.abort.signal, sink: run.sink, log: run.log };
	const outcome = await runAgent(lease, deps, { ...prepared, worktree }, agentRun);
	const result = toResult(outcome, step.outcomes, () =>
		missingArtefacts(worktree.path, step.produces),
	);
	if (result.status !== "completed" || step.produces.length === 0) return result;
	return publishStep({ lease, publisher: deps.publisher, step, worktree, result }, run.log);
}
