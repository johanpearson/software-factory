import { approval, runEvent, type schema } from "@factory/db";
import { and, asc, desc, eq, gt, inArray, lt, lte, type SQL, sql } from "drizzle-orm";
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

interface Entered {
	stepKey: string;
	/** The parallel step it was entered as a branch of, if any. */
	branchOf: string | null;
}

// What the lookups below read from a run event's payload. Each reads only the fields its event
// type carries; the others come back null.
const eventColumns = {
	id: runEvent.id,
	stepKey: sql<string>`${runEvent.payload}->>'stepKey'`,
	branchOf: sql<string | null>`${runEvent.payload}->>'branchOf'`,
	approvalId: sql<string>`${runEvent.payload}->>'approvalId'`,
};

/** Run events matching a filter, newest first or oldest first. */
function eventsWhere(db: Db, query: { filter: SQL | undefined; newestFirst: boolean }) {
	return db
		.select(eventColumns)
		.from(runEvent)
		.where(query.filter)
		.orderBy(query.newestFirst ? desc(runEvent.id) : asc(runEvent.id));
}

/** The step entry (or retry) this step run came from. */
async function entryOf(db: Db, stepRunId: string) {
	const filter = and(
		eq(runEvent.stepRunId, stepRunId),
		inArray(runEvent.type, ["step.entered", "step.retry_scheduled"]),
	);
	const [entry] = await eventsWhere(db, { filter, newestFirst: true }).limit(1);
	return entry;
}

/** The run's last approval decision before an event. */
async function decisionBefore(db: Db, at: { runId: string; eventId: number }) {
	const filter = and(
		eq(runEvent.runId, at.runId),
		eq(runEvent.type, "approval.decided"),
		lt(runEvent.id, at.eventId),
	);
	const [found] = await eventsWhere(db, { filter, newestFirst: true }).limit(1);
	return found;
}

/** The steps the run entered after one event and up to another, oldest first. */
function enteredBetween(db: Db, span: { runId: string; afterId: number; upToId: number }) {
	const filter = and(
		eq(runEvent.runId, span.runId),
		eq(runEvent.type, "step.entered"),
		gt(runEvent.id, span.afterId),
		lte(runEvent.id, span.upToId),
	);
	return eventsWhere(db, { filter, newestFirst: false });
}

/**
 * Whether an entry is the one the operator's request sent the run to: the first step entered
 * after the decision, or a branch of it when that step is a parallel step and the run has entered
 * nothing but its branches since.
 */
function answersDecision(entry: Entered, since: readonly Entered[]): boolean {
	const [first, ...rest] = since;
	if (!first) return false;
	if (entry.branchOf === null) return first.stepKey === entry.stepKey;
	return first.stepKey === entry.branchOf && rest.every((e) => e.branchOf === entry.branchOf);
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
 * `changes_requested` and it is the first step entered after that decision, or a branch of that
 * step when it is a parallel step. Retries keep the reason, because they are not new entries; the
 * step after it does not get it.
 */
export async function revisionRequestFor(
	db: Db,
	runId: string,
	stepRunId: string,
): Promise<RevisionRequest | null> {
	const entry = await entryOf(db, stepRunId);
	if (!entry) return null;
	const decided = await decisionBefore(db, { runId, eventId: entry.id });
	if (!decided) return null;

	const since = await enteredBetween(db, { runId, afterId: decided.id, upToId: entry.id });
	const [row] = await db
		.select({ status: approval.status, reason: approval.decisionReason })
		.from(approval)
		.where(eq(approval.id, decided.approvalId));
	if (row?.status !== "changes_requested" || !answersDecision(entry, since)) return null;

	const artefacts = await boundArtefacts(db, decided.approvalId);
	return {
		reason: clipReason(row.reason ?? ""),
		previousArtefacts: artefacts.map(({ type, repo, path }) => ({ type, repo, path })),
	};
}
