import { readdirSync } from "node:fs";
import { posix } from "node:path";
import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import {
	AgentTaskStep,
	expandStep,
	type JobLease,
	type JobResult,
	type ProducedArtefact,
	StepVariableError,
} from "@factory/contracts";
import type { Logger } from "@factory/secrets";
import { LeaseLostError, type WorkerApi } from "../api-client.ts";
import { createApprovalGate } from "./approval-gate.ts";
import { checkArtefacts } from "./artefact-checks.ts";
import { EventSink } from "./event-sink.ts";
import { ToolPolicyError } from "./init-tools.ts";
import { foundArtefacts, missingArtefacts } from "./produces.ts";
import { buildPrompt, pickOutcome } from "./prompt.ts";
import type { ArtefactPublisher } from "./publish-artefacts.ts";
import { toResumeAt } from "./resume-at.ts";
import type { RoleRegistry } from "./role-files.ts";
import { runSession, type SessionOutcome } from "./run-session.ts";
import { buildSessionOptions } from "./session-options.ts";
import { TOOL_PROFILES } from "./tool-profiles.ts";
import { ensureWorktree } from "./worktree.ts";

export interface RunJobDeps {
	api: WorkerApi;
	/** Loaded from `ai/roles/` at startup. */
	roles: RoleRegistry;
	/** The SDK's `query()`, injected so tests need no real session. */
	startSession(input: { prompt: string; options: Options }): AsyncIterable<SDKMessage>;
	workerEnv: NodeJS.ProcessEnv;
	repoDir: string;
	workspacesRoot: string;
	log: Logger;
	/** Overridable for tests. */
	prepareWorktree?: typeof ensureWorktree;
	listWorkspaces?: (root: string) => string[];
	/**
	 * Commits and pushes the files a step declared. A step with `produces` and no publisher
	 * fails, because an approval could not bind to anything.
	 */
	publisher?: ArtefactPublisher;
	approvalPollMs?: number;
	maxTurns?: number;
}

const listDirs = (root: string) => {
	try {
		return readdirSync(root).map((name) => posix.join(root, name));
	} catch {
		return [];
	}
};

const failed = (error: string, retryable: boolean): JobResult => ({
	status: "failed",
	error: error.slice(0, 4000),
	retryable,
});

/**
 * Runs one leased job to a result and reports it. It never throws for job-level problems: those
 * become `failed` results. It posts nothing after the API says the lease is lost, because the
 * step belongs to someone else by then.
 */
export async function runJob(lease: JobLease, deps: RunJobDeps): Promise<void> {
	const log = deps.log.child({ stepRunId: lease.stepRunId, runId: lease.runId });
	const abort = new AbortController();
	let leaseLost = false;
	let cancelled = false;
	const sink = new EventSink((events) => deps.api.postEvents(lease.stepRunId, events));

	const beat = setInterval(
		async () => {
			try {
				const { cancelRequested } = await deps.api.heartbeat(lease.stepRunId);
				if (cancelRequested) {
					cancelled = true;
					abort.abort();
				}
			} catch (err) {
				if (err instanceof LeaseLostError) {
					leaseLost = true;
					abort.abort();
				} else {
					log.warn({ err }, "heartbeat failed; will retry");
				}
			}
		},
		Math.max(1000, (lease.leaseSeconds * 1000) / 3),
	);

	let result: JobResult;
	try {
		result = await execute(lease, deps, abort, sink, log);
		if (cancelled) result = { status: "cancelled" };
		await sink.flush();
	} catch (err) {
		if (err instanceof LeaseLostError) leaseLost = true;
		else log.error({ err }, "job failed");
		result = cancelled
			? { status: "cancelled" }
			: failed(err instanceof Error ? err.message : String(err), !(err instanceof ToolPolicyError));
	} finally {
		clearInterval(beat);
	}

	if (leaseLost) {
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

async function execute(
	lease: JobLease,
	deps: RunJobDeps,
	abort: AbortController,
	sink: EventSink,
	log: Logger,
): Promise<JobResult> {
	const parsed = AgentTaskStep.safeParse(lease.step);
	if (!parsed.success) return failed("the leased step is not a valid agent_task", false);
	// From here on only the expanded step is used, so the prompt, the file check, the commit and
	// the pre-approved write rule all see the same paths.
	let step: ReturnType<typeof AgentTaskStep.parse>;
	try {
		step = expandStep(parsed.data, lease.runContext);
	} catch (err) {
		// The context does not change on a retry.
		if (err instanceof StepVariableError) return failed(err.message, false);
		throw err;
	}
	const setup = deps.roles.setupFor(step.role);
	if (!setup) return failed(`no tool profile is defined for role "${step.role}"`, false);
	const profile = TOOL_PROFILES[setup.profile];

	const worktree = await (deps.prepareWorktree ?? ensureWorktree)({
		repoDir: deps.repoDir,
		workspacesRoot: deps.workspacesRoot,
		runId: lease.runId,
	});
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
		signal: abort.signal,
	});

	const outcome = await runSession({
		stream: deps.startSession({ prompt: buildPrompt(step, lease.runContext), options }),
		profile,
		role: step.role,
		emit: (event) => sink.push(event),
		onInit: ({ tools, missing }) => {
			log.info({ tools }, "session tools");
			if (missing.length > 0) log.warn({ missing }, "session lacks tools its profile grants");
		},
	});
	const result = toResult(outcome, step.outcomes, () =>
		missingArtefacts(worktree.path, step.produces),
	);
	if (result.status !== "completed" || step.produces.length === 0) return result;

	const defects = checkArtefacts(worktree.path, foundArtefacts(worktree.path, step.produces));
	if (defects.length > 0) return failed(`an artefact is not valid: ${defects.join("; ")}`, true);

	// The agent's claim passed the file check; now the worker commits the evidence.
	if (!deps.publisher) {
		return failed("the step declares artefacts but this worker has no incubator configured", false);
	}
	try {
		const published = await deps.publisher.publish({
			worktree: worktree.path,
			branch: worktree.branch,
			runId: lease.runId,
			stepKey: lease.stepKey,
			produces: step.produces,
		});
		if (published.leftOut.length > 0) {
			log.warn(
				{ leftOut: published.leftOut },
				"files outside the declared paths were not committed",
			);
		}
		if (published.pullRequestError) {
			// The document is pushed and recorded, so this is not worth failing the step for.
			log.warn({ reason: published.pullRequestError }, "could not open the pull request");
		}
		return {
			...result,
			artefacts: published.artefacts,
			output: {
				...(result.output as Record<string, unknown>),
				...(published.pullRequestUrl ? { pullRequestUrl: published.pullRequestUrl } : {}),
			},
		};
	} catch (err) {
		// Usually the network or GitHub; the files are still in the worktree for the retry.
		return failed(
			`could not publish the artefacts: ${err instanceof Error ? err.message : String(err)}`,
			true,
		);
	}
}

function toResult(
	outcome: SessionOutcome,
	outcomes: readonly string[],
	findMissing: () => ProducedArtefact[],
): JobResult {
	switch (outcome.kind) {
		case "completed": {
			// The agent's final message is a claim; the files are the evidence (Phase 1a demo, #42).
			const missing = findMissing();
			if (missing.length > 0) {
				const list = missing.map((m) => `${m.type} at ${m.path}`).join(", ");
				return failed(`the step ended without producing: ${list}`, true);
			}
			const picked = pickOutcome(outcomes, outcome.result);
			if (!picked) {
				// A retry would hit the same ambiguity, so do not spend one.
				return failed(`the agent did not end with an OUTCOME line (${outcomes.join(", ")})`, false);
			}
			return {
				status: "completed",
				outcome: picked,
				output: { result: outcome.result },
				artefacts: [],
			};
		}
		case "usage_limit":
			return {
				status: "paused",
				reason: "Subscription usage limit reached",
				resumeAt: toResumeAt(outcome.resetsAt),
			};
		case "failed":
			return failed(outcome.error, true);
	}
}
