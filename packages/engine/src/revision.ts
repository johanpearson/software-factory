import { approval, runEvent, type schema } from "@factory/db";
import { and, asc, desc, eq, gt, inArray, lt, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { boundArtefacts } from "./artefact-queries.ts";

type Db = NodePgDatabase<typeof schema>;

/** The operator's reason reaches the agent's prompt, so it is cut to a size a prompt can carry. */
export const MAX_REVISION_REASON_CHARS = 2000;

export interface RevisionRequest {
	reason: string;
	/** What the agent wrote last time; it reads the files itself. */
	previousArtefacts: { type: string; repo: string; path: string }[];
}

/** The step entry (or retry) this step run came from. */
async function entryOf(db: Db, stepRunId: string) {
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
	return entry;
}

interface NeighbourQuery {
	runId: string;
	type: "approval.decided" | "step.entered";
	/** `before` finds the nearest earlier event, `after` the nearest later one. */
	side: "before" | "after";
	eventId: number;
}

/** The run's nearest event of one type on one side of another event. */
async function neighbourEvent({ runId, type, side, eventId }: NeighbourQuery, db: Db) {
	const before = side === "before";
	const [found] = await db
		.select({
			id: runEvent.id,
			stepKey: sql<string>`${runEvent.payload}->>'stepKey'`,
			approvalId: sql<string>`${runEvent.payload}->>'approvalId'`,
		})
		.from(runEvent)
		.where(
			and(
				eq(runEvent.runId, runId),
				eq(runEvent.type, type),
				before ? lt(runEvent.id, eventId) : gt(runEvent.id, eventId),
			),
		)
		.orderBy(before ? desc(runEvent.id) : asc(runEvent.id))
		.limit(1);
	return found;
}

/** The key of the step the run entered first after the event, if it entered one. */
async function firstStepAfter(db: Db, after: Pick<NeighbourQuery, "runId" | "eventId">) {
	const entered = await neighbourEvent({ ...after, type: "step.entered", side: "after" }, db);
	return entered?.stepKey;
}

const clipReason = (reason: string): string =>
	reason.length > MAX_REVISION_REASON_CHARS
		? `${reason.slice(0, MAX_REVISION_REASON_CHARS)}…`
		: reason;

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
	const entry = await entryOf(db, stepRunId);
	if (!entry) return null;
	const decided = await neighbourEvent(
		{ runId, type: "approval.decided", side: "before", eventId: entry.id },
		db,
	);
	if (!decided) return null;

	const firstStepKey = await firstStepAfter(db, { runId, eventId: decided.id });
	const [row] = await db
		.select({ status: approval.status, reason: approval.decisionReason })
		.from(approval)
		.where(eq(approval.id, decided.approvalId));
	if (row?.status !== "changes_requested" || firstStepKey !== entry.stepKey) return null;

	const artefacts = await boundArtefacts(db, decided.approvalId);
	return {
		reason: clipReason(row.reason ?? ""),
		previousArtefacts: artefacts.map(({ type, repo, path }) => ({ type, repo, path })),
	};
}
