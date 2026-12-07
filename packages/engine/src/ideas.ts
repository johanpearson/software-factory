// Idea queries for the API. Like runs.ts, these take an open `Db`.
import {
	type ArtefactRef,
	type IdeaStatus,
	type IdeaView,
	type OpportunityAssessmentFrontMatter,
	parseAssessmentFrontMatter,
} from "@factory/contracts";
import { idea, type schema } from "@factory/db";
import { desc, eq, type SQL } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { type ArtefactReader, ArtefactVerificationError, contentHashOf } from "./approvals.ts";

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

/** The artefact type the Stage 1 workflow reports; its front matter feeds the idea. */
export const ASSESSMENT_ARTEFACT_TYPE = "opportunity_assessment";

/**
 * What the operator's decision on an assessment copies to the idea, or null when the decision is
 * not about an assessment. Reads the document at the commit the approval is bound to and checks
 * it against the recorded hash, so the numbers are the ones in the text the operator was shown.
 *
 * Approving needs a valid, readable document: accepting an idea on numbers nobody can verify is
 * worse than refusing. Rejecting does not. Saying no grants nothing, so a document that cannot be
 * read, does not match its record or has bad front matter must not stop it; the idea is rejected
 * without numbers.
 */
export async function assessmentToApply(
	reader: ArtefactReader | undefined,
	bound: readonly { ref: ArtefactRef }[],
	decision: "approved" | "rejected" | "changes_requested",
): Promise<{ front: OpportunityAssessmentFrontMatter | null } | null> {
	if (decision === "changes_requested") return null;
	const target = bound.find((b) => b.ref.type === ASSESSMENT_ARTEFACT_TYPE)?.ref;
	if (!target) return null;
	if (decision === "approved") return { front: await readFrontMatter(reader, target) };
	try {
		return { front: await readFrontMatter(reader, target) };
	} catch {
		return { front: null };
	}
}

/** Throws `ArtefactVerificationError` unless the document is readable, intact and well formed. */
async function readFrontMatter(
	reader: ArtefactReader | undefined,
	target: ArtefactRef,
): Promise<OpportunityAssessmentFrontMatter> {
	const name = `${target.repo}:${target.path}@${target.commitSha}`;
	if (!reader) {
		throw new ArtefactVerificationError(`cannot read ${name}: no artefact reader is configured`);
	}
	const bytes = await reader.read(target);
	if (!bytes) throw new ArtefactVerificationError(`${name} cannot be read`);
	// A commit cannot change, so a different hash means the record or the source is wrong.
	if (contentHashOf(bytes) !== target.contentHash) {
		throw new ArtefactVerificationError(`${name} does not match its recorded hash`);
	}
	const parsed = parseAssessmentFrontMatter(new TextDecoder().decode(bytes));
	if (!parsed.ok) {
		throw new ArtefactVerificationError(`${name} has no valid verdict and score: ${parsed.error}`);
	}
	return parsed.value;
}
