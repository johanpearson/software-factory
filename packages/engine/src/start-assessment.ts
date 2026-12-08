import { idea } from "@factory/db";
import { and, eq } from "drizzle-orm";
import { audit } from "./audit.ts";
import type { Actor, EngineContext, Tx } from "./context.ts";
import { IdeaStateError, NotFoundError } from "./errors.ts";
import { OPPORTUNITY_ASSESS_KEY } from "./ideas.ts";
import { requireOperator } from "./permissions.ts";
import { startRun } from "./start-run.ts";

/** Moves a captured idea to `assessing` and returns the text the agent will read. */
async function claimIdea(ctx: EngineContext, tx: Tx, ideaId: string) {
	// The status guard is in the UPDATE, so two concurrent calls cannot both pass it.
	const [claim] = await tx.db
		.update(idea)
		.set({ status: "assessing", updatedAt: ctx.now() })
		.where(and(eq(idea.id, ideaId), eq(idea.status, "captured")))
		.returning({
			id: idea.id,
			title: idea.title,
			description: idea.description,
			tags: idea.tags,
		});
	if (claim) return claim;
	const [current] = await tx.db
		.select({ status: idea.status })
		.from(idea)
		.where(eq(idea.id, ideaId));
	if (!current) throw new NotFoundError(`no idea ${ideaId}`);
	throw new IdeaStateError(`idea is ${current.status}; only a captured idea can be assessed`);
}

/**
 * Starts the opportunity.assess workflow for an idea. The status change, the run and both audit
 * events commit together, so a second call cannot start a second run.
 */
export async function startIdeaAssessment(
	ctx: EngineContext,
	tx: Tx,
	ideaId: string,
	actor: Actor,
): Promise<{ runId: string }> {
	requireOperator(actor, "start assessments");
	const claim = await claimIdea(ctx, tx, ideaId);
	const { runId } = await startRun(
		ctx,
		tx,
		{
			key: OPPORTUNITY_ASSESS_KEY,
			// `ideaId` fills {ideaId} in the steps; `idea` is what the agent reads.
			context: {
				ideaId,
				idea: { title: claim.title, description: claim.description, tags: claim.tags },
			},
		},
		actor,
	);
	await tx.db.update(idea).set({ assessmentRunId: runId }).where(eq(idea.id, ideaId));
	await audit(tx.db, actor, {
		action: "idea.assessment_started",
		subjectType: "idea",
		subjectId: ideaId,
		data: { runId },
	});
	return { runId };
}
