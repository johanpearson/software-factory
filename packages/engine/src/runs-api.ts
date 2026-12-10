// The engine's run commands and queries: definitions, runs, step outcomes and artefact references.

import type {
	ArtefactRef,
	RunDetail,
	RunSummary,
	WorkflowDefinitionInput,
} from "@factory/contracts";
import { artefact, workflowRun } from "@factory/db";
import { and, eq, isNull } from "drizzle-orm";
import { archiveRun } from "./archive-run.ts";
import { cancelRun } from "./cancel-run.ts";
import type { Actor, CommandResult, EngineContext } from "./context.ts";
import { NotFoundError } from "./errors.ts";
import type { EngineEvent } from "./reducer.ts";
import { registerDefinition } from "./register-definition.ts";
import type { RunLinkPolicy } from "./run-links.ts";
import { loadRunDetail, loadRuns } from "./runs.ts";
import { startRun } from "./start-run.ts";
import { applyStepEvent } from "./step-events.ts";
import { read, transaction } from "./unit-of-work.ts";

export class RunsApi {
	readonly #ctx: EngineContext;

	constructor(ctx: EngineContext) {
		this.#ctx = ctx;
	}

	#stepEvent(stepRunId: string, actor: Actor, event: EngineEvent): Promise<CommandResult> {
		return transaction(this.#ctx, (tx) =>
			applyStepEvent(this.#ctx, tx, { stepRunId, actor, event }),
		);
	}

	registerDefinition(
		input: WorkflowDefinitionInput | unknown,
		actor: Actor,
	): Promise<{ id: string; created: boolean }> {
		return transaction(this.#ctx, ({ db }) => registerDefinition(db, input, actor));
	}

	/** Starts a run on a definition version (the latest if none is given) and enters its first step. */
	start(
		params: { definitionKey: string; version?: number; context?: Record<string, unknown> },
		actor: Actor,
	): Promise<{ runId: string }> {
		const { definitionKey: key, ...rest } = params;
		return transaction(this.#ctx, (tx) => startRun(this.#ctx, tx, { key, ...rest }, actor));
	}

	/** A step finished with one of its outcomes: an agent's result or an approval decision. */
	completeStep(
		stepRunId: string,
		result: { outcome: string; output?: unknown },
		actor: Actor,
	): Promise<CommandResult> {
		const { outcome, output } = result;
		return this.#stepEvent(stepRunId, actor, {
			type: "step_completed",
			stepRunId,
			outcome,
			output,
		});
	}

	/** A step attempt failed. Retryable failures use the step's retry policy. */
	failStep(
		stepRunId: string,
		failure: { error: string; retryable?: boolean },
		actor: Actor,
	): Promise<CommandResult> {
		const { error, retryable = true } = failure;
		return this.#stepEvent(stepRunId, actor, { type: "step_failed", stepRunId, error, retryable });
	}

	/** The worker stopped the step after a cancel request. */
	acknowledgeCancel(stepRunId: string, actor: Actor): Promise<CommandResult> {
		return this.#stepEvent(stepRunId, actor, { type: "cancel_acknowledged", stepRunId });
	}

	cancel(runId: string, reason: string, actor: Actor): Promise<CommandResult> {
		return transaction(this.#ctx, (tx) => cancelRun(this.#ctx, tx, { runId, reason }, actor));
	}

	archive(runId: string, actor: Actor): Promise<CommandResult> {
		return transaction(this.#ctx, (tx) => archiveRun(this.#ctx, tx, runId, actor));
	}

	list(
		filter: { status?: string; archived?: "hide" | "show"; limit?: number } = {},
	): Promise<RunSummary[]> {
		const conditions = [
			filter.status ? eq(workflowRun.status, filter.status) : undefined,
			filter.archived === "show" ? undefined : isNull(workflowRun.archivedAt),
		];
		return read(this.#ctx, (db) =>
			loadRuns(db, { where: and(...conditions), limit: filter.limit ?? 50 }),
		);
	}

	/** With no repositories to link to, the detail carries no links. */
	async get(runId: string, links: RunLinkPolicy = { repos: [] }): Promise<RunDetail> {
		const detail = await read(this.#ctx, (db) => loadRunDetail(db, runId, links));
		if (!detail) throw new NotFoundError(`no run ${runId}`);
		return detail;
	}

	/** One recorded artefact reference. The content stays in git; callers read it by commit. */
	async getArtefact(artefactId: string): Promise<ArtefactRef & { id: string }> {
		const [row] = await read(this.#ctx, (db) =>
			db.select().from(artefact).where(eq(artefact.id, artefactId)),
		);
		if (!row) throw new NotFoundError(`no artefact ${artefactId}`);
		const { id, type, repo, path, commitSha, contentHash } = row;
		return { id, type, repo, path, commitSha, contentHash };
	}
}
