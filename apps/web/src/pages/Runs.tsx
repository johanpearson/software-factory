import { ArchiveRunResponse, RunSummary } from "@factory/contracts";
import { useState } from "react";
import { z } from "zod";
import { ApiError, apiGet, apiPost } from "../api.ts";
import { useResource } from "../resource.ts";
import { Loadable } from "./Loadable.tsx";
import { RunsTable } from "./RunsTable.tsx";

const RunList = z.object({ runs: z.array(RunSummary) });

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
					runs.length === 0 ? <p>No runs yet.</p> : <RunsTable runs={runs} onArchive={archive} />
				}
			</Loadable>
		</section>
	);
}
