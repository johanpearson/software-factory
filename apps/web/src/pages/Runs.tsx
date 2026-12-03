import { RunSummary } from "@factory/contracts";
import { z } from "zod";
import { apiGet } from "../api.ts";
import { useResource } from "../resource.ts";
import { Loadable, Time } from "./parts.tsx";

const RunList = z.object({ runs: z.array(RunSummary) });

export function Runs() {
	const { state } = useResource(() => apiGet("/runs", RunList));
	return (
		<section>
			<h2>Runs</h2>
			<Loadable state={state}>
				{({ runs }) =>
					runs.length === 0 ? (
						<p>No runs yet.</p>
					) : (
						<table>
							<thead>
								<tr>
									<th>Workflow</th>
									<th>Status</th>
									<th>Step</th>
									<th>Started</th>
								</tr>
							</thead>
							<tbody>
								{runs.map((run) => (
									<tr key={run.id}>
										<td>
											<a href={`#/runs/${run.id}`}>
												{run.definitionKey} v{run.definitionVersion}
											</a>
										</td>
										<td>{run.status}</td>
										<td>{run.currentStepKey ?? "–"}</td>
										<td>
											<Time iso={run.createdAt} />
										</td>
									</tr>
								))}
							</tbody>
						</table>
					)
				}
			</Loadable>
		</section>
	);
}
