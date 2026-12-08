import { approval, stepRun } from "@factory/db";
import { and, desc, eq } from "drizzle-orm";
import { boundArtefacts } from "./artefact-queries.ts";
import type { Db } from "./context.ts";

export interface ApprovalStepRef {
	runId: string;
	/** The approval step's key in the workflow definition. */
	stepKey: string;
}

/**
 * The one commit the operator's latest approval of a step is bound to, or null when there is no
 * approval, nothing bound, or the artefacts sit at different commits. The merge step merges only
 * this commit, so ambiguity must not pick one.
 */
export async function approvedCommit(db: Db, ref: ApprovalStepRef): Promise<string | null> {
	const [latest] = await db
		.select({ id: approval.id })
		.from(approval)
		.innerJoin(stepRun, eq(stepRun.id, approval.stepRunId))
		.where(
			and(
				eq(approval.runId, ref.runId),
				eq(stepRun.stepKey, ref.stepKey),
				eq(approval.status, "approved"),
			),
		)
		.orderBy(desc(approval.decidedAt))
		.limit(1);
	if (!latest) return null;
	const commits = new Set((await boundArtefacts(db, latest.id)).map((a) => a.commitSha));
	return commits.size === 1 ? ([...commits][0] ?? null) : null;
}
