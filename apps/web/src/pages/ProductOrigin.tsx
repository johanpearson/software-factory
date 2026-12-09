import { IdeaView } from "@factory/contracts";
import { apiGet } from "../api.ts";
import { useResource } from "../resource.ts";
import { Loadable } from "./Loadable.tsx";

/** The idea the product came from, with the assessment that accepted it. */
export function ProductOrigin({ ideaId }: { ideaId: string }) {
	const { state } = useResource(() => apiGet(`/ideas/${ideaId}`, IdeaView), 0);
	return (
		<Loadable state={state}>
			{(idea) => (
				<>
					<h3>Idea and assessment</h3>
					<p>
						<a href={`#/ideas/${idea.id}`}>{idea.title}</a> · Verdict: {idea.verdict ?? "–"} ·
						Score: {idea.score ?? "–"}
					</p>
					<h3>Runs</h3>
					{idea.assessmentRunId ? (
						<ul>
							<li>
								<a href={`#/runs/${idea.assessmentRunId}`}>Opportunity assessment</a>
							</li>
						</ul>
					) : (
						<p>No runs yet.</p>
					)}
				</>
			)}
		</Loadable>
	);
}
