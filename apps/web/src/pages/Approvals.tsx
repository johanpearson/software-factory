import { ApprovalView } from "@factory/contracts";
import { z } from "zod";
import { apiGet } from "../api.ts";
import { useResource } from "../resource.ts";
import { ApprovalCard } from "./ApprovalCard.tsx";
import { Loadable } from "./Loadable.tsx";

const ApprovalList = z.object({ approvals: z.array(ApprovalView) });

export function Approvals() {
	const { state, reload } = useResource(() => apiGet("/approvals?status=pending", ApprovalList));
	return (
		<section>
			<h2>Approvals inbox</h2>
			<Loadable state={state}>
				{({ approvals }) =>
					approvals.length === 0 ? (
						<p>Nothing is waiting for you.</p>
					) : (
						approvals.map((a) => <ApprovalCard key={a.id} approval={a} onDecided={reload} />)
					)
				}
			</Loadable>
		</section>
	);
}
