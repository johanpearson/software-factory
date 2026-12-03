// Read models for the usage page and the overview (issue #18). Subscription cost is notional:
// what the same tokens would cost at list price, never money spent (10 §3).
import { z } from "zod";
import { RunSummary } from "./runs.ts";

export const UsageQuery = z
	.strictObject({
		from: z.iso.datetime().optional(),
		to: z.iso.datetime().optional(),
	})
	.refine((q) => !q.from || !q.to || q.from < q.to, "from must be before to");
export type UsageQuery = z.infer<typeof UsageQuery>;

export const UsageTotals = z.object({
	sessions: z.int(),
	failures: z.int(),
	inputTokens: z.number(),
	outputTokens: z.number(),
	cacheReadTokens: z.number(),
	cacheWriteTokens: z.number(),
	notionalCostUsd: z.number(),
	// Null while no record has a billed cost, which is always the case for subscription sessions.
	billedCostUsd: z.number().nullable(),
});
export type UsageTotals = z.infer<typeof UsageTotals>;

/** `key` is null for sessions that did not report the dimension (no role, no model). */
export const UsageRow = UsageTotals.extend({ key: z.string().nullable() });
export type UsageRow = z.infer<typeof UsageRow>;

export const SessionUsage = z.object({
	id: z.uuid(),
	createdAt: z.iso.datetime(),
	runId: z.uuid().nullable(),
	workflowKey: z.string().nullable(),
	role: z.string().nullable(),
	model: z.string().nullable(),
	billingType: z.enum(["subscription", "metered"]),
	inputTokens: z.int(),
	outputTokens: z.int(),
	notionalCostUsd: z.number().nullable(),
	durationMs: z.int().nullable(),
	success: z.boolean(),
});
export type SessionUsage = z.infer<typeof SessionUsage>;

export const UsageSummary = z.object({
	from: z.iso.datetime(),
	to: z.iso.datetime(),
	totals: UsageTotals,
	byRole: z.array(UsageRow),
	byWorkflow: z.array(UsageRow),
	byModel: z.array(UsageRow),
	/** Newest first, capped; the totals above cover the whole range. */
	sessions: z.array(SessionUsage),
});
export type UsageSummary = z.infer<typeof UsageSummary>;

export const RunningStep = z.object({
	runId: z.uuid(),
	workflowKey: z.string(),
	stepKey: z.string(),
	attempt: z.int(),
	startedAt: z.iso.datetime().nullable(),
	workerName: z.string().nullable(),
});
export type RunningStep = z.infer<typeof RunningStep>;

export const Overview = z.object({
	runningSteps: z.array(RunningStep),
	pendingApprovals: z.int(),
	recentFailures: z.array(RunSummary),
	usageLast7Days: UsageTotals,
	/** Set while a step is waiting out a subscription usage limit (10 §4). */
	subscriptionPausedUntil: z.iso.datetime().nullable(),
});
export type Overview = z.infer<typeof Overview>;
