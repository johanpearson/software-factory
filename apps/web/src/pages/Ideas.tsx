import { IdeaStatus, IdeaView } from "@factory/contracts";
import { useState } from "react";
import { z } from "zod";
import { apiGet } from "../api.ts";
import { useResource } from "../resource.ts";
import { CaptureForm } from "./CaptureForm.tsx";
import { IdeasTable } from "./IdeasTable.tsx";
import { Loadable } from "./Loadable.tsx";

const IdeaList = z.object({ ideas: z.array(IdeaView) });

export function Ideas() {
	const [status, setStatus] = useState<IdeaStatus | "">("");
	const [showArchived, setShowArchived] = useState(false);
	const query = new URLSearchParams({ archived: showArchived ? "show" : "hide" });
	if (status) query.set("status", status);
	const { state, reload } = useResource(() => apiGet(`/ideas?${query}`, IdeaList));

	return (
		<section>
			<h2>Ideas</h2>
			<CaptureForm onCaptured={reload} />
			<h3>Captured ideas</h3>
			<label>
				Status{" "}
				<select
					value={status}
					onChange={(e) => {
						setStatus(e.target.value === "" ? "" : IdeaStatus.parse(e.target.value));
						reload();
					}}
				>
					<option value="">All</option>
					{IdeaStatus.options.map((s) => (
						<option key={s} value={s}>
							{s}
						</option>
					))}
				</select>
			</label>{" "}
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
			<Loadable state={state}>
				{({ ideas }) =>
					ideas.length === 0 ? <p>No ideas yet.</p> : <IdeasTable ideas={ideas} onChange={reload} />
				}
			</Loadable>
		</section>
	);
}
