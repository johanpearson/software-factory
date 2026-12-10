import { UsageTotals } from "@factory/contracts";
import { apiGet } from "../api.ts";
import { useResource } from "../resource.ts";
import { Loadable } from "./Loadable.tsx";
import { money } from "./money.ts";

/** The product's notional cost to date, its idea's assessment included. */
export function ProductCost({ productId }: { productId: string }) {
	const { state } = useResource(() => apiGet(`/products/${productId}/usage`, UsageTotals));
	return (
		<Loadable state={state}>
			{(u) => (
				<p>
					Notional cost to date: {money(u.notionalCostUsd)} over {u.sessions} sessions (
					<a href="#/cost">by month</a>)
				</p>
			)}
		</Loadable>
	);
}
