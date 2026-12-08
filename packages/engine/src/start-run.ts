import { workflowRun } from "@factory/db";
import { audit } from "./audit.ts";
import type { Actor, EngineContext, Tx } from "./context.ts";
import { type DefinitionRef, resolveDefinition } from "./definition-lookup.ts";
import { event } from "./run-event.ts";
import { transition } from "./transition.ts";

export interface StartRunParams extends DefinitionRef {
	context?: Record<string, unknown>;
}

/**
 * Starts a run on a definition version (the latest if none is given) and enters its first step.
 * Takes a transaction, so a caller can start a run in the same transaction as its own change.
 */
export async function startRun(
	ctx: EngineContext,
	tx: Tx,
	params: StartRunParams,
	actor: Actor,
): Promise<{ runId: string }> {
	const { id, def } = await resolveDefinition(ctx, tx.db, params);
	const [run] = await tx.db
		.insert(workflowRun)
		.values({ definitionId: id, context: params.context ?? {} })
		.returning({ id: workflowRun.id });
	if (!run) throw new Error("run insert returned nothing");
	await event(tx.db, {
		runId: run.id,
		stepRunId: null,
		type: "run.created",
		payload: { key: def.key, version: def.version },
	});
	const started = await transition(ctx, tx, { runId: run.id, event: { type: "start" } });
	if (!started.applied) throw new Error(`new run not started: ${started.reason}`);
	await audit(tx.db, actor, {
		action: "workflow_run.started",
		subjectType: "workflow_run",
		subjectId: run.id,
		data: { key: def.key, version: def.version },
	});
	return { runId: run.id };
}
