// Links to where a run's work landed on GitHub. The engine checks every URL against the run's
// repositories before it reaches the page, so this renders only what the API vouched for.
import type { RunRepository } from "@factory/contracts";
import { ExternalLink } from "./ExternalLink.tsx";

export function RepositoryLinks({ repositories }: { repositories: RunRepository[] }) {
	if (repositories.length === 0) return null;
	return (
		<p>
			Repository:{" "}
			{repositories.map((r, i) => (
				<span key={r.name}>
					{i > 0 && ", "}
					<ExternalLink href={r.url}>{r.name}</ExternalLink>
				</span>
			))}
		</p>
	);
}
