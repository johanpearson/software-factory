import type { IdeaView } from "@factory/contracts";
import { ArchiveIdeaButton } from "./ArchiveIdeaButton.tsx";
import { Time } from "./Time.tsx";

/** An idea being assessed is decided by its run, so it cannot be archived until that finishes. */
export const canArchive = (idea: IdeaView) => idea.status !== "assessing" && !idea.archivedAt;

export function IdeasTable({ ideas, onChange }: { ideas: IdeaView[]; onChange: () => void }) {
	return (
		<table>
			<thead>
				<tr>
					<th>Idea</th>
					<th>Status</th>
					<th>Verdict</th>
					<th>Score</th>
					<th>Captured</th>
					<th>Actions</th>
				</tr>
			</thead>
			<tbody>
				{ideas.map((idea) => (
					<tr key={idea.id}>
						<td>
							<a href={`#/ideas/${idea.id}`}>{idea.title}</a>
						</td>
						<td>
							{idea.status}
							{idea.archivedAt && <small> (archived)</small>}
						</td>
						<td>{idea.verdict ?? "–"}</td>
						<td>{idea.score ?? "–"}</td>
						<td>
							<Time iso={idea.createdAt} />
						</td>
						<td>{canArchive(idea) && <ArchiveIdeaButton ideaId={idea.id} onDone={onChange} />}</td>
					</tr>
				))}
			</tbody>
		</table>
	);
}
