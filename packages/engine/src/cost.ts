// Notional cost by product, month and week (issue #129, 10 §4). Every figure is notional: the
// subscription bills nothing per session, so these are list-price values of the tokens used.
import type { CostReport, PeriodCost } from "@factory/contracts";
import { product, type schema, usageRecord, workflowDefinition, workflowRun } from "@factory/db";
import { and, eq, gte, lt, or, type SQL, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";

type Db = NodePgDatabase<typeof schema>;

const MONTHS = 6;
const WEEKS = 8;
const DAY_MS = 24 * 3600 * 1000;

/** Periods oldest first, as ISO dates, and the half-open range they cover. */
export interface Periods {
	starts: string[];
	from: Date;
	to: Date;
}

const isoDate = (d: Date): string => d.toISOString().slice(0, 10);

/** `count` periods ending with the one `start(0)` begins; `start(n)` is n periods later. */
function lastPeriods(count: number, start: (offset: number) => Date): Periods {
	const starts = Array.from({ length: count }, (_, i) => isoDate(start(i - count + 1)));
	return { starts, from: start(1 - count), to: start(1) };
}

/** The last six calendar months in UTC, this one included. */
export function monthPeriods(now: Date): Periods {
	return lastPeriods(
		MONTHS,
		(offset) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1)),
	);
}

/** The last eight weeks, Monday to Monday in UTC, as Postgres's date_trunc('week') counts them. */
export function weekPeriods(now: Date): Periods {
	const daysSinceMonday = (now.getUTCDay() + 6) % 7;
	const monday =
		Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - daysSinceMonday * DAY_MS;
	return lastPeriods(WEEKS, (offset) => new Date(monday + offset * 7 * DAY_MS));
}

// A run belongs to a product through its context: product.define runs carry `productId`, and the
// assessment runs of the idea it was promoted from carry `ideaId`. An idea has at most one product.
export const runOfProduct = or(
	sql`${product.id}::text = ${workflowRun.context}->>'productId'`,
	sql`${product.ideaId}::text = ${workflowRun.context}->>'ideaId'`,
);

const costColumns = {
	sessions: sql<number>`count(*)::int`,
	inputTokens: sql<number>`coalesce(sum(${usageRecord.inputTokens}), 0)::float8`,
	outputTokens: sql<number>`coalesce(sum(${usageRecord.outputTokens}), 0)::float8`,
	notionalCostUsd: sql<number>`coalesce(sum(${usageRecord.estimatedCost}), 0)::float8`,
};

interface Grouping {
	unit: "week" | "month";
	periods: Periods;
	key: SQL<string | null>;
	/** An aggregate, so it stays out of GROUP BY: one key has one name. */
	name: SQL<string | null>;
}

async function costBy(db: Db, grouping: Grouping): Promise<PeriodCost[]> {
	const { unit, periods, key, name } = grouping;
	// The unit is inlined, not bound: a bound parameter in both SELECT and GROUP BY counts as two
	// different expressions to Postgres.
	const period = sql<string>`to_char(date_trunc('${sql.raw(unit)}', ${usageRecord.createdAt}, 'UTC'), 'YYYY-MM-DD')`;
	return db
		.select({ period, key, name, ...costColumns })
		.from(usageRecord)
		.leftJoin(workflowRun, eq(workflowRun.id, usageRecord.runId))
		.leftJoin(workflowDefinition, eq(workflowDefinition.id, workflowRun.definitionId))
		.leftJoin(product, runOfProduct)
		.where(and(gte(usageRecord.createdAt, periods.from), lt(usageRecord.createdAt, periods.to)))
		.groupBy(period, key)
		.orderBy(period, key);
}

const productsByMonth = (periods: Periods): Grouping => ({
	unit: "month",
	periods,
	key: sql`${product.id}::text`,
	name: sql`max(${product.name})`,
});

const byWeek = (periods: Periods, key: SQL<string | null>): Grouping => ({
	unit: "week",
	periods,
	key,
	name: sql`null`,
});

export async function loadCostReport(db: Db, now: Date): Promise<CostReport> {
	const months = monthPeriods(now);
	const weeks = weekPeriods(now);
	return {
		months: months.starts,
		weeks: weeks.starts,
		byProductMonth: await costBy(db, productsByMonth(months)),
		byRoleWeek: await costBy(db, byWeek(weeks, sql`${usageRecord.role}`)),
		byWorkflowWeek: await costBy(db, byWeek(weeks, sql`${workflowDefinition.key}`)),
	};
}
