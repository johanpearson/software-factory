// Read-only usage and overview queries for the dashboard. Like runs.ts, these take an open `Db`.
import type {
	Overview,
	RunningStep,
	SessionUsage,
	UsageRow,
	UsageSummary,
	UsageTotals,
} from "@factory/contracts";
import {
	approval,
	jobLease,
	type schema,
	stepRun,
	usageRecord,
	worker,
	workflowDefinition,
	workflowRun,
} from "@factory/db";
import { and, desc, eq, gte, isNull, lt, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { loadRuns } from "./runs.ts";

type Db = NodePgDatabase<typeof schema>;

const DAY_MS = 24 * 3600 * 1000;
const SESSION_LIMIT = 50;

// Sums come back from Postgres as strings (bigint, numeric). float8 is exact up to 2^53, far
// beyond any token count here.
export const totalsColumns = {
	sessions: sql<number>`count(*)::int`,
	failures: sql<number>`count(*) filter (where not ${usageRecord.success})::int`,
	inputTokens: sql<number>`coalesce(sum(${usageRecord.inputTokens}), 0)::float8`,
	outputTokens: sql<number>`coalesce(sum(${usageRecord.outputTokens}), 0)::float8`,
	cacheReadTokens: sql<number>`coalesce(sum(${usageRecord.cacheReadTokens}), 0)::float8`,
	cacheWriteTokens: sql<number>`coalesce(sum(${usageRecord.cacheWriteTokens}), 0)::float8`,
	notionalCostUsd: sql<number>`coalesce(sum(${usageRecord.estimatedCost}), 0)::float8`,
	billedCostUsd: sql<number | null>`sum(${usageRecord.billedCost})::float8`,
};

function inRange(from: Date, to: Date) {
	return and(gte(usageRecord.createdAt, from), lt(usageRecord.createdAt, to));
}

export async function loadTotals(db: Db, from: Date, to: Date): Promise<UsageTotals> {
	const [row] = await db.select(totalsColumns).from(usageRecord).where(inRange(from, to));
	if (!row) throw new Error("an aggregate query returned no row");
	return row;
}

export async function loadUsageSummary(
	db: Db,
	range: { from?: string; to?: string },
	now: Date,
): Promise<UsageSummary> {
	const to = range.to ? new Date(range.to) : now;
	const from = range.from ? new Date(range.from) : new Date(to.getTime() - 7 * DAY_MS);
	const where = inRange(from, to);

	const grouped = async (key: ReturnType<typeof sql<string | null>>): Promise<UsageRow[]> =>
		db
			.select({ key, ...totalsColumns })
			.from(usageRecord)
			.leftJoin(workflowRun, eq(workflowRun.id, usageRecord.runId))
			.leftJoin(workflowDefinition, eq(workflowDefinition.id, workflowRun.definitionId))
			.where(where)
			.groupBy(key)
			.orderBy(desc(totalsColumns.notionalCostUsd), key);

	const sessions = await db
		.select({
			id: usageRecord.id,
			createdAt: usageRecord.createdAt,
			runId: usageRecord.runId,
			workflowKey: workflowDefinition.key,
			role: usageRecord.role,
			model: usageRecord.model,
			billingType: usageRecord.billingType,
			inputTokens: usageRecord.inputTokens,
			outputTokens: usageRecord.outputTokens,
			notionalCostUsd: sql<number | null>`${usageRecord.estimatedCost}::float8`,
			durationMs: usageRecord.durationMs,
			success: usageRecord.success,
		})
		.from(usageRecord)
		.leftJoin(workflowRun, eq(workflowRun.id, usageRecord.runId))
		.leftJoin(workflowDefinition, eq(workflowDefinition.id, workflowRun.definitionId))
		.where(where)
		.orderBy(desc(usageRecord.createdAt), desc(usageRecord.id))
		.limit(SESSION_LIMIT);

	return {
		from: from.toISOString(),
		to: to.toISOString(),
		totals: await loadTotals(db, from, to),
		byRole: await grouped(sql<string | null>`${usageRecord.role}`),
		byWorkflow: await grouped(sql<string | null>`${workflowDefinition.key}`),
		byModel: await grouped(sql<string | null>`${usageRecord.model}`),
		sessions: sessions.map((s) => ({
			...s,
			createdAt: s.createdAt.toISOString(),
			billingType: s.billingType as SessionUsage["billingType"],
		})),
	};
}

async function loadRunningSteps(db: Db): Promise<RunningStep[]> {
	const rows = await db
		.select({
			runId: stepRun.runId,
			workflowKey: workflowDefinition.key,
			stepKey: stepRun.stepKey,
			attempt: stepRun.attempt,
			startedAt: stepRun.startedAt,
			workerName: worker.name,
		})
		.from(stepRun)
		.innerJoin(workflowRun, eq(workflowRun.id, stepRun.runId))
		.innerJoin(workflowDefinition, eq(workflowDefinition.id, workflowRun.definitionId))
		// The live lease says which worker holds the step.
		.leftJoin(jobLease, and(eq(jobLease.stepRunId, stepRun.id), isNull(jobLease.endedAt)))
		.leftJoin(worker, eq(worker.id, jobLease.workerId))
		.where(eq(stepRun.status, "running"))
		.orderBy(stepRun.startedAt);
	return rows.map((r) => ({ ...r, startedAt: r.startedAt?.toISOString() ?? null }));
}

/** When the latest scheduled retry of a paused step is due, in epoch milliseconds; null if none. */
async function loadResumeMs(db: Db): Promise<number | null> {
	// A paused attempt is followed by a queued one; the retry event holds the delay (07, engine).
	const waiting = await db.execute<{ resume_ms: string | number | null }>(sql`
		select extract(epoch from max(e.occurred_at + make_interval(secs => (e.payload->>'delaySeconds')::int))) * 1000 as resume_ms
		from step_run next
		join step_run prev
		  on prev.run_id = next.run_id and prev.step_key = next.step_key and prev.attempt = next.attempt - 1
		join run_event e on e.step_run_id = next.id and e.type = 'step.retry_scheduled'
		where next.status = 'queued' and prev.status = 'paused'
	`);
	// Epoch milliseconds, because the driver hands raw timestamps back as strings. It may hand the
	// float back as a string too, so convert.
	const raw = waiting.rows[0]?.resume_ms;
	return raw == null ? null : Number(raw);
}

export async function loadOverview(db: Db, now: Date): Promise<Overview> {
	const weekAgo = new Date(now.getTime() - 7 * DAY_MS);
	const [pending] = await db
		.select({ count: sql<number>`count(*)::int` })
		.from(approval)
		.where(eq(approval.status, "pending"));
	const resumeMs = await loadResumeMs(db);

	return {
		runningSteps: await loadRunningSteps(db),
		pendingApprovals: pending?.count ?? 0,
		recentFailures: await loadRuns(db, {
			// Archiving a failed run is how the operator clears it from this list.
			where: and(
				eq(workflowRun.status, "failed"),
				gte(workflowRun.updatedAt, weekAgo),
				isNull(workflowRun.archivedAt),
			),
			limit: 5,
		}),
		usageLast7Days: await loadTotals(db, weekAgo, new Date(now.getTime() + 1000)),
		subscriptionPausedUntil:
			resumeMs !== null && resumeMs > now.getTime() ? new Date(resumeMs).toISOString() : null,
	};
}
