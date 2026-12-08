import type { IdeaView, UpdateIdeaRequest } from "@factory/contracts";
import { idea } from "@factory/db";
import { and, eq } from "drizzle-orm";
import { audit } from "./audit.ts";
import type { Actor, EngineContext, Tx } from "./context.ts";
import { IdeaStateError, NotFoundError } from "./errors.ts";
import { toIdeaView } from "./ideas.ts";
import { requireOperator } from "./permissions.ts";

/**
 * Edits the text of a captured idea. Once an assessment starts, the text is what the agent read,
 * so it is locked. The status guard sits in the UPDATE, so an edit cannot race a start.
 */
export async function editIdea(
	ctx: EngineContext,
	tx: Tx,
	edit: { ideaId: string; changes: UpdateIdeaRequest },
	actor: Actor,
): Promise<IdeaView> {
	const { ideaId, changes } = edit;
	requireOperator(actor, "edit ideas");
	const [row] = await tx.db
		.update(idea)
		.set({ ...changes, updatedAt: ctx.now() })
		.where(and(eq(idea.id, ideaId), eq(idea.status, "captured")))
		.returning();
	if (!row) {
		const [current] = await tx.db
			.select({ status: idea.status })
			.from(idea)
			.where(eq(idea.id, ideaId));
		if (!current) throw new NotFoundError(`no idea ${ideaId}`);
		throw new IdeaStateError(`idea is ${current.status}; only a captured idea can be edited`);
	}
	await audit(tx.db, actor, {
		action: "idea.edited",
		subjectType: "idea",
		subjectId: ideaId,
		data: { fields: Object.keys(changes) },
	});
	return toIdeaView(row);
}
