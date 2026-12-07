import { IdeaView, StartAssessmentResponse } from "@factory/contracts";
import { useState } from "react";
import { ApiError, apiGet, apiPost } from "../api.ts";
import { useResource } from "../resource.ts";
import { Loadable, Time } from "./parts.tsx";

export function IdeaDetail({ id }: { id: string }) {
	const { state, reload } = useResource(() => apiGet(`/ideas/${id}`, IdeaView));
	return (
		<section>
			<p>
				<a href="#/ideas">All ideas</a>
			</p>
			<Loadable state={state}>
				{(idea) => (
					<>
						<h2>{idea.title}</h2>
						<p>
							Status: {idea.status} · Verdict: {idea.verdict ?? "–"} · Score: {idea.score ?? "–"} ·
							captured <Time iso={idea.createdAt} />
						</p>
						{idea.tags.length > 0 && <p>Tags: {idea.tags.join(", ")}</p>}
						{/* Text, not markdown: the operator wrote it, but it is shown as written. */}
						<p style={{ whiteSpace: "pre-wrap" }}>{idea.description || "No description."}</p>

						<h3>Opportunity assessment</h3>
						{idea.assessmentRunId && (
							<p>
								<a href={`#/runs/${idea.assessmentRunId}`}>Open the assessment run</a>
							</p>
						)}
						{idea.status === "captured" ? (
							<StartAssessment ideaId={idea.id} onStarted={reload} />
						) : (
							<p>
								{idea.status === "assessing"
									? "The assessment is running or waiting for your decision."
									: `This idea is ${idea.status}.`}
							</p>
						)}
					</>
				)}
			</Loadable>
		</section>
	);
}

function StartAssessment({ ideaId, onStarted }: { ideaId: string; onStarted: () => void }) {
	const [message, setMessage] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	async function start() {
		setBusy(true);
		setMessage(null);
		try {
			await apiPost(`/ideas/${ideaId}/assessment`, StartAssessmentResponse);
			// The reloaded idea is `assessing` and links to its run, which is the confirmation.
			onStarted();
		} catch (err) {
			setMessage(err instanceof ApiError ? err.message : "Could not start the assessment.");
			setBusy(false);
		}
	}

	return (
		<>
			{message && <p role="alert">{message}</p>}
			<button type="button" disabled={busy} onClick={start}>
				Start opportunity assessment
			</button>
		</>
	);
}
