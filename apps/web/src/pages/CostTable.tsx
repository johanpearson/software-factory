import type { PeriodCost } from "@factory/contracts";
import type { ReactNode } from "react";
import { type PivotRow, pivot } from "./cost-pivot.ts";
import { money } from "./money.ts";

export interface CostTableProps {
	title: string;
	periods: string[];
	rows: PeriodCost[];
	/** How a period's first day reads in the header, for example "7 Dec" or "Dec 2026". */
	periodLabel: (isoDate: string) => string;
	rowLabel: (row: PivotRow) => ReactNode;
}

/** Notional cost with one row per key and one column per period. */
export function CostTable({ title, periods, rows, periodLabel, rowLabel }: CostTableProps) {
	const pivoted = pivot(rows, periods);
	return (
		<>
			<h3>{title}</h3>
			{pivoted.length === 0 ? (
				<p>No usage in these periods.</p>
			) : (
				<table aria-label={title}>
					<thead>
						<tr>
							<th>Name</th>
							{periods.map((p) => (
								<th key={p}>{periodLabel(p)}</th>
							))}
							<th>Total</th>
						</tr>
					</thead>
					<tbody>
						{pivoted.map((r) => (
							<tr key={r.key ?? "(none)"}>
								<td>{rowLabel(r)}</td>
								{r.costs.map((c, i) => (
									<td key={periods[i]}>{c === 0 ? "–" : money(c)}</td>
								))}
								<td>{money(r.total)}</td>
							</tr>
						))}
					</tbody>
				</table>
			)}
		</>
	);
}
