import { approval, runEvent, type schema } from "@factory/db";
import { and, asc, desc, eq, gt, inArray, lt, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { boundArtefacts } from "./approvals.ts";

type Db = NodePgDatabase<typeof schema>;

/** The operator's reason reaches the agent's prompt, so it is cut to a size a prompt can carry. */
export const MAX_REVISION_REASON_CHARS = 2000;

export interface RevisionRequest {
	reason: string;
	/** What the agent wrote last time; it reads the files itself. */
	previousArtefacts: { type: string; repo: string; path: string }[];
}

/**
 * What the operator asked to change, for the step the run entered because of that request.
 *
 * Derived from the run's event log when the job is leased, so there is no second copy of the
 * reason to keep in step with the approval. A step qualifies when the last decision before it was
 * `changes_requested` and it is the first step entered after that decision. Retries of that step
 * keep the reason, because they are not new entries; the step after it does not get it.
 */
export async function revisionRequestFor(
	db: Db,
	runId: string,
	stepRunId: string,
): Promise<RevisionRequest | null> {
	const [entry] = await db
		.select({ id: runEvent.id, stepKey: sql<string>`${runEvent.payload}->>'stepKey'` })
		.from(runEvent)
		.where(
			and(
				eq(runEvent.stepRunId, stepRunId),
				inArray(runEvent.type, ["step.entered", "step.retry_scheduled"]),
			),
		)
		.orderBy(desc(runEvent.id))
		.limit(1);
	if (!entry) return null;

	const [decided] = await db
		.select({ id: runEvent.id, approvalId: sql<string>`${runEvent.payload}->>'approvalId'` })
		.from(runEvent)
		.where(
			and(
				eq(runEvent.runId, runId),
				eq(runEvent.type, "approval.decided"),
				lt(runEvent.id, entry.id),
			),
		)
		.orderBy(desc(runEvent.id))
		.limit(1);
	if (!decided) return null;

	const [firstEntered] = await db
		.select({ stepKey: sql<string>`${runEvent.payload}->>'stepKey'` })
		.from(runEvent)
		.where(
			and(
				eq(runEvent.runId, runId),
				eq(runEvent.type, "step.entered"),
				gt(runEvent.id, decided.id),
			),
		)
		.orderBy(asc(runEvent.id))
		.limit(1);
	const [row] = await db
		.select({ status: approval.status, reason: approval.decisionReason })
		.from(approval)
		.where(eq(approval.id, decided.approvalId));
	if (row?.status !== "changes_requested" || firstEntered?.stepKey !== entry.stepKey) return null;

	const reason = row.reason ?? "";
	return {
		reason:
			reason.length > MAX_REVISION_REASON_CHARS
				? `${reason.slice(0, MAX_REVISION_REASON_CHARS)}…`
				: reason,
		previousArtefacts: (await boundArtefacts(db, decided.approvalId)).map(
			({ type, repo, path }) => ({ type, repo, path }),
		),
	};
}
