import { IdeaView } from "@factory/contracts";
import { apiGet } from "../api.ts";
import { useResource } from "../resource.ts";
import { Loadable } from "./Loadable.tsx";

/** The idea the product came from, and the runs that assessed and defined it. */
export function ProductOrigin({
	ideaId,
	defineRunId,
}: {
	ideaId: string;
	defineRunId: string | null;
}) {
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
					{idea.assessmentRunId || defineRunId ? (
						<ul>
							{idea.assessmentRunId && (
								<li>
									<a href={`#/runs/${idea.assessmentRunId}`}>Opportunity assessment</a>
								</li>
							)}
							{defineRunId && (
								<li>
									<a href={`#/runs/${defineRunId}`}>Product definition</a>
								</li>
							)}
						</ul>
					) : (
						<p>No runs yet.</p>
					)}
				</>
			)}
		</Loadable>
	);
}
