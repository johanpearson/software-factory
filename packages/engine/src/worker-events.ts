import type { UsageReport, WorkerEvent } from "@factory/contracts";
import { runEvent, usageRecord } from "@factory/db";
import type { Db, EngineContext } from "./context.ts";
import { liveLease } from "./lease-guard.ts";
import { requireRunId } from "./step-run-owner.ts";
import { transaction } from "./unit-of-work.ts";

interface UsageContext {
	runId: string;
	stepRunId: string;
	workerId: string;
}

function usageRow(where: UsageContext, u: UsageReport) {
	return {
		...where,
		billingType: u.billingType,
		provider: u.provider,
		model: u.model,
		runtimeProfile: u.runtimeProfile,
		role: u.role,
		inputTokens: u.inputTokens,
		outputTokens: u.outputTokens,
		cacheReadTokens: u.cacheReadTokens,
		cacheWriteTokens: u.cacheWriteTokens,
		// Notional for subscription sessions; never recorded as billed.
		estimatedCost: u.estimatedCostUsd.toFixed(6),
		billedCost: u.billingType === "subscription" ? null : u.estimatedCostUsd.toFixed(6),
		durationMs: u.durationMs,
		success: u.success,
		error: u.error,
	};
}

async function insertUsage(db: Db, where: UsageContext, events: readonly WorkerEvent[]) {
	const usage = events.flatMap((e) => (e.kind === "usage" ? [e.data] : []));
	if (usage.length === 0) return;
	await db.insert(usageRecord).values(usage.map((u) => usageRow(where, u)));
}

/**
 * Appends worker events to the run's log. They are the audit of what the agent did, so each
 * is stored under a `worker.` type that no engine transition can collide with.
 */
export async function recordWorkerEvents(
	ctx: EngineContext,
	holder: { stepRunId: string; workerId: string },
	events: readonly WorkerEvent[],
): Promise<void> {
	const { stepRunId, workerId } = holder;
	await transaction(ctx, async ({ db }) => {
		await liveLease(ctx, db, holder);
		const runId = await requireRunId(db, stepRunId);
		await db.insert(runEvent).values(
			events.map((e) => ({
				runId: runId,
				stepRunId,
				type: `worker.${e.kind}`,
				payload: e.data,
			})),
		);
		// Every AI session yields a usage row, subscription ones included (invariant 4). It
		// shares the event's transaction so the log and the meter cannot disagree.
		await insertUsage(db, { runId: runId, stepRunId, workerId }, events);
	});
}
