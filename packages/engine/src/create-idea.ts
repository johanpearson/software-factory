import type { CreateIdeaRequest, IdeaView } from "@factory/contracts";
import { idea } from "@factory/db";
import { audit } from "./audit.ts";
import type { Actor, Tx } from "./context.ts";
import { toIdeaView } from "./ideas.ts";
import { requireOperator } from "./permissions.ts";

export async function createIdea(
	tx: Tx,
	input: CreateIdeaRequest,
	actor: Actor,
): Promise<IdeaView> {
	requireOperator(actor, "capture ideas");
	const [row] = await tx.db.insert(idea).values(input).returning();
	if (!row) throw new Error("idea insert returned nothing");
	await audit(tx.db, actor, {
		action: "idea.created",
		subjectType: "idea",
		subjectId: row.id,
		data: { title: row.title },
	});
	return toIdeaView(row);
}
