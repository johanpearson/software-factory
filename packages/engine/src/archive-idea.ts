import { idea } from "@factory/db";
import { eq } from "drizzle-orm";
import { audit } from "./audit.ts";
import type { Actor, CommandResult, EngineContext, Tx } from "./context.ts";
import { IdeaStateError, NotFoundError } from "./errors.ts";
import { requireOperator } from "./permissions.ts";

/**
 * Hides an idea from the list. An idea cannot be deleted (audit events and runs refer to it), and
 * one that is being assessed has a run that will decide its status, so that one stays visible.
 */
export async function archiveIdea(
	ctx: EngineContext,
	tx: Tx,
	ideaId: string,
	actor: Actor,
): Promise<CommandResult> {
	requireOperator(actor, "archive ideas");
	const { db } = tx;
	const [row] = await db
		.select({ status: idea.status, archivedAt: idea.archivedAt })
		.from(idea)
		.where(eq(idea.id, ideaId))
		.for("update");
	if (!row) throw new NotFoundError(`no idea ${ideaId}`);
	if (row.status === "assessing") {
		throw new IdeaStateError("idea is assessing; wait for the assessment to finish");
	}
	if (row.archivedAt) return { applied: false, reason: "idea is already archived" };
	await db.update(idea).set({ archivedAt: ctx.now() }).where(eq(idea.id, ideaId));
	await audit(db, actor, {
		action: "idea.archived",
		subjectType: "idea",
		subjectId: ideaId,
		data: { status: row.status },
	});
	return { applied: true };
}
