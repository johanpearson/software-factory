import type { PeriodCost } from "@factory/contracts";

/** One key's notional cost per period, in the order of the period list, and its total. */
export interface PivotRow {
	key: string | null;
	name: string | null;
	costs: number[];
	total: number;
}

/** Turns per-period rows into one row per key, the most expensive first. */
export function pivot(rows: PeriodCost[], periods: string[]): PivotRow[] {
	const byKey = new Map<string | null, PivotRow>();
	for (const r of rows) {
		const column = periods.indexOf(r.period);
		if (column < 0) continue;
		const row = byKey.get(r.key) ?? {
			key: r.key,
			name: r.name,
			costs: periods.map(() => 0),
			total: 0,
		};
		row.costs[column] = (row.costs[column] ?? 0) + r.notionalCostUsd;
		row.total += r.notionalCostUsd;
		byKey.set(r.key, row);
	}
	return [...byKey.values()].sort((a, b) => b.total - a.total);
}
