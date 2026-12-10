import { IdeaView } from "@factory/contracts";
import { apiGet } from "../api.ts";
import { useResource } from "../resource.ts";
import { IdeaActions } from "./IdeaActions.tsx";
import { Loadable } from "./Loadable.tsx";
import { PromoteIdea } from "./PromoteIdea.tsx";
import { RunGitLinks } from "./RunGitLinks.tsx";
import { StartAssessment } from "./StartAssessment.tsx";
import { Time } from "./Time.tsx";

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
							{idea.archivedAt && " · archived"}
						</p>
						<IdeaActions idea={idea} onChange={reload} />
						{idea.tags.length > 0 && <p>Tags: {idea.tags.join(", ")}</p>}
						{/* Text, not markdown: the operator wrote it, but it is shown as written. */}
						<p style={{ whiteSpace: "pre-wrap" }}>{idea.description || "No description."}</p>

						<h3>Opportunity assessment</h3>
						{idea.assessmentRunId && (
							<>
								<p>
									<a href={`#/runs/${idea.assessmentRunId}`}>Open the assessment run</a>
								</p>
								<RunGitLinks runId={idea.assessmentRunId} />
							</>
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
						{idea.status === "accepted" && <PromoteIdea idea={idea} />}
					</>
				)}
			</Loadable>
		</section>
	);
}
