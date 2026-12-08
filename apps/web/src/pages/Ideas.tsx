import { IdeaView } from "@factory/contracts";
import { z } from "zod";
import { apiGet } from "../api.ts";
import { useResource } from "../resource.ts";
import { CaptureForm } from "./CaptureForm.tsx";
import { Loadable } from "./Loadable.tsx";
import { Time } from "./Time.tsx";

const IdeaList = z.object({ ideas: z.array(IdeaView) });

export function Ideas() {
	const { state, reload } = useResource(() => apiGet("/ideas", IdeaList));
	return (
		<section>
			<h2>Ideas</h2>
			<CaptureForm onCaptured={reload} />
			<h3>Captured ideas</h3>
			<Loadable state={state}>
				{({ ideas }) =>
					ideas.length === 0 ? (
						<p>No ideas yet.</p>
					) : (
						<table>
							<thead>
								<tr>
									<th>Idea</th>
									<th>Status</th>
									<th>Verdict</th>
									<th>Score</th>
									<th>Captured</th>
								</tr>
							</thead>
							<tbody>
								{ideas.map((idea) => (
									<tr key={idea.id}>
										<td>
											<a href={`#/ideas/${idea.id}`}>{idea.title}</a>
										</td>
										<td>{idea.status}</td>
										<td>{idea.verdict ?? "–"}</td>
										<td>{idea.score ?? "–"}</td>
										<td>
											<Time iso={idea.createdAt} />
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
