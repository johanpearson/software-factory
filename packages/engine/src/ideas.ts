// Idea queries for the API. Like runs.ts, these take an open `Db`.
import type { IdeaStatus, IdeaView } from "@factory/contracts";
import { idea, type schema } from "@factory/db";
import { desc, eq, type SQL } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";

type Db = NodePgDatabase<typeof schema>;

/** The workflow "start assessment" runs. Registered by the Stage 1 workflow (issue #17). */
export const OPPORTUNITY_ASSESS_KEY = "opportunity.assess";

export function toIdeaView(row: typeof idea.$inferSelect): IdeaView {
	return {
		id: row.id,
		title: row.title,
		description: row.description,
		status: row.status as IdeaStatus,
		tags: row.tags,
		source: row.source,
		verdict: row.verdict,
		score: row.score,
		assessmentRunId: row.assessmentRunId,
		archivedAt: row.archivedAt?.toISOString() ?? null,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	};
}

export async function loadIdeas(
	db: Db,
	options: { where?: SQL; limit: number },
): Promise<IdeaView[]> {
	const rows = await db
		.select()
		.from(idea)
		.where(options.where)
		.orderBy(desc(idea.createdAt), desc(idea.id))
		.limit(options.limit);
	return rows.map(toIdeaView);
}

/** Returns null when the idea does not exist. */
export async function loadIdea(db: Db, ideaId: string): Promise<IdeaView | null> {
	const [row] = await loadIdeas(db, { where: eq(idea.id, ideaId), limit: 1 });
	return row ?? null;
}
