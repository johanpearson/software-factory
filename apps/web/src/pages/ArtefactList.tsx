import type { ArtefactRef } from "@factory/contracts";

/** Content stays in git (ADR 0007); the dashboard shows where it is and which version was bound. */
export function ArtefactList({
	artefacts,
}: {
	artefacts: readonly (ArtefactRef & { title?: string | null })[];
}) {
	if (artefacts.length === 0) return <p>None.</p>;
	return (
		<ul>
			{artefacts.map((a) => (
				<li key={`${a.repo}:${a.path}@${a.commitSha}`}>
					{a.title ?? a.path} <small>({a.type})</small>
					<br />
					<code>
						{a.repo}:{a.path}@{a.commitSha.slice(0, 12)}
					</code>
					<br />
					<small>
						<code>{a.contentHash}</code>
					</small>
				</li>
			))}
		</ul>
	);
}
