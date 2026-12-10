import { RunDetail } from "@factory/contracts";
import { apiGet } from "../api.ts";
import { useResource } from "../resource.ts";
import { PullRequestLinks } from "./PullRequestLinks.tsx";
import { RepositoryLinks } from "./RepositoryLinks.tsx";

/** The latest pull request a run's steps reported, and its repository, for pages that link to a run. */
export function RunGitLinks({ runId }: { runId: string }) {
	const { state } = useResource(() => apiGet(`/runs/${runId}`, RunDetail), 0);
	if (state.kind !== "ok") return null;
	const { steps, repositories } = state.data;
	const latest = steps.findLast((s) => s.pullRequest)?.pullRequest ?? null;
	return (
		<>
			{latest && (
				<p>
					Latest pull request
					<PullRequestLinks pullRequest={latest} />
				</p>
			)}
			<RepositoryLinks repositories={repositories} />
		</>
	);
}
