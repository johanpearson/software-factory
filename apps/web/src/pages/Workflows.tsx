import { DefinitionList, DefinitionSummary } from "@factory/contracts";
import { useState } from "react";
import { ApiError, apiGet, apiPost } from "../api.ts";
import { useResource } from "../resource.ts";
import { DefinitionStatus } from "./DefinitionStatus.tsx";
import { Loadable } from "./Loadable.tsx";

/** Every registered workflow version (issue #133). Retiring hides an unused one from new runs. */
export function Workflows() {
	const [message, setMessage] = useState<string | null>(null);
	const { state, reload } = useResource(() => apiGet("/workflows", DefinitionList));

	async function retire(id: string) {
		setMessage(null);
		try {
			await apiPost(`/workflows/${id}/retire`, DefinitionSummary);
			reload();
		} catch (err) {
			setMessage(err instanceof ApiError ? err.message : "Could not retire the definition.");
		}
	}

	return (
		<section>
			<h2>Workflows</h2>
			<p>
				A retired version cannot start new runs. Only versions that no run uses can be retired, so
				every run stays readable.
			</p>
			{message && <p role="alert">{message}</p>}
			<Loadable state={state}>
				{({ definitions }) => (
					<table aria-label="Workflow definitions">
						<thead>
							<tr>
								<th>Workflow</th>
								<th>Version</th>
								<th>Registered</th>
								<th>Runs</th>
								<th>Status</th>
							</tr>
						</thead>
						<tbody>
							{definitions.map((d) => (
								<tr key={d.id}>
									<td>{d.key}</td>
									<td>{d.version}</td>
									<td>{new Date(d.createdAt).toLocaleDateString()}</td>
									<td>{d.runCount}</td>
									<td>
										<DefinitionStatus definition={d} onRetire={retire} />
									</td>
								</tr>
							))}
						</tbody>
					</table>
				)}
			</Loadable>
		</section>
	);
}
