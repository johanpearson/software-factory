import { CostReport } from "@factory/contracts";
import { apiGet } from "../api.ts";
import { useResource } from "../resource.ts";
import { CostTable } from "./CostTable.tsx";
import type { PivotRow } from "./cost-pivot.ts";
import { Loadable } from "./Loadable.tsx";

// Periods are UTC dates, so format them in UTC or a western time zone shows the day before.
const monthLabel = (iso: string) =>
	new Date(iso).toLocaleDateString(undefined, { month: "short", year: "numeric", timeZone: "UTC" });
const weekLabel = (iso: string) =>
	new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", timeZone: "UTC" });

const productLabel = (r: PivotRow) =>
	r.key ? <a href={`#/products/${r.key}`}>{r.name}</a> : "No product";

/** Notional cost per product per month, and per week by role and workflow (issue #129). */
export function Cost() {
	const { state } = useResource(() => apiGet("/usage/cost", CostReport));
	return (
		<section>
			<h2>Cost</h2>
			<p>
				All figures are notional: what the tokens would cost at list price. Subscription sessions
				are not billed per token. A product includes the assessment of the idea it came from.
			</p>
			<Loadable state={state}>
				{(c) => (
					<>
						<CostTable
							title="Notional cost by product, per month"
							periods={c.months}
							rows={c.byProductMonth}
							periodLabel={monthLabel}
							rowLabel={productLabel}
						/>
						<CostTable
							title="Notional cost by role, per week"
							periods={c.weeks}
							rows={c.byRoleWeek}
							periodLabel={weekLabel}
							rowLabel={(r) => r.key ?? "unknown"}
						/>
						<CostTable
							title="Notional cost by workflow, per week"
							periods={c.weeks}
							rows={c.byWorkflowWeek}
							periodLabel={weekLabel}
							rowLabel={(r) => r.key ?? "no workflow"}
						/>
						<p>Weeks start on Monday, in UTC.</p>
					</>
				)}
			</Loadable>
		</section>
	);
}
