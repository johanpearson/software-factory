import type { DefinitionSummary, RetireBlocker } from "@factory/contracts";
import { workflowDefinition } from "@factory/db";
import { eq } from "drizzle-orm";
import { audit } from "./audit.ts";
import type { Actor, EngineContext, Tx } from "./context.ts";
import { loadDefinitions } from "./definitions.ts";
import { DefinitionStateError, NotFoundError } from "./errors.ts";
import { requireOperator } from "./permissions.ts";

const REFUSALS: Record<RetireBlocker, string> = {
	used_by_runs: "runs use it, and a run stays pinned to its definition",
	newest_of_factory_workflow: "it is the newest active version of a workflow the factory starts",
};

/** The definition, locked against a run starting on it until this transaction ends. */
async function lockedDefinition(tx: Tx, definitionId: string): Promise<DefinitionSummary> {
	// FOR UPDATE waits for any startRun holding the row FOR SHARE (definition-lookup.ts). The count
	// below is a new statement, so it sees that run once its transaction has committed.
	const [locked] = await tx.db
		.select({ id: workflowDefinition.id })
		.from(workflowDefinition)
		.where(eq(workflowDefinition.id, definitionId))
		.for("update");
	const [summary] = locked ? await loadDefinitions(tx.db, { onlyId: definitionId }) : [];
	if (!summary) throw new NotFoundError(`no definition ${definitionId}`);
	return summary;
}

/** Retires a definition no run uses, so no run can start on it. The row and its runs stay readable. */
export async function retireDefinition(
	ctx: EngineContext,
	tx: Tx,
	definitionId: string,
	actor: Actor,
): Promise<DefinitionSummary> {
	requireOperator(actor, "retire workflow definitions");
	const summary = await lockedDefinition(tx, definitionId);
	const name = `${summary.key}@${summary.version}`;
	if (summary.retiredAt) throw new DefinitionStateError(`${name} is already retired`);
	if (summary.retireBlocker) {
		throw new DefinitionStateError(`${name} cannot be retired: ${REFUSALS[summary.retireBlocker]}`);
	}
	const retiredAt = ctx.now();
	await tx.db
		.update(workflowDefinition)
		.set({ retiredAt })
		.where(eq(workflowDefinition.id, definitionId));
	await audit(tx.db, actor, {
		action: "workflow_definition.retired",
		subjectType: "workflow_definition",
		subjectId: definitionId,
		data: { key: summary.key, version: summary.version },
	});
	return { ...summary, retiredAt: retiredAt.toISOString() };
}
