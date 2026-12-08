import type { RunSummary } from "@factory/contracts";
import { Time } from "./Time.tsx";

// The API refuses to archive anything else (409), so this only decides when to show the button.
const FINISHED = new Set(["succeeded", "failed", "rejected", "cancelled"]);

export function RunsTable({
	runs,
	onArchive,
}: {
	runs: RunSummary[];
	onArchive: (id: string) => void;
}) {
	return (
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
								<button type="button" onClick={() => onArchive(run.id)}>
									Archive
								</button>
							)}
						</td>
					</tr>
				))}
			</tbody>
		</table>
	);
}
