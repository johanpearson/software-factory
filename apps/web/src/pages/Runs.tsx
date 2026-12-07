import { ArchiveRunResponse, RunSummary } from "@factory/contracts";
import { useState } from "react";
import { z } from "zod";
import { ApiError, apiGet, apiPost } from "../api.ts";
import { useResource } from "../resource.ts";
import { Loadable, Time } from "./parts.tsx";

const RunList = z.object({ runs: z.array(RunSummary) });

// The API refuses to archive anything else (409), so this only decides when to show the button.
const FINISHED = new Set(["succeeded", "failed", "rejected", "cancelled"]);

export function Runs() {
	const [showArchived, setShowArchived] = useState(false);
	const [message, setMessage] = useState<string | null>(null);
	const { state, reload } = useResource(() =>
		apiGet(`/runs?archived=${showArchived ? "show" : "hide"}`, RunList),
	);

	async function archive(id: string) {
		setMessage(null);
		try {
			await apiPost(`/runs/${id}/archive`, ArchiveRunResponse);
			reload();
		} catch (err) {
			setMessage(err instanceof ApiError ? err.message : "Could not archive the run.");
		}
	}

	return (
		<section>
			<h2>Runs</h2>
			<label>
				<input
					type="checkbox"
					checked={showArchived}
					onChange={(e) => {
						setShowArchived(e.target.checked);
						reload();
					}}
				/>{" "}
				Show archived
			</label>
			{message && <p role="alert">{message}</p>}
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
									<th />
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
										<td>
											{run.status}
											{run.archivedAt && <small> (archived)</small>}
										</td>
										<td>{run.currentStepKey ?? "–"}</td>
										<td>
											<Time iso={run.createdAt} />
										</td>
										<td>
											{FINISHED.has(run.status) && !run.archivedAt && (
												<button type="button" onClick={() => archive(run.id)}>
													Archive
												</button>
											)}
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
