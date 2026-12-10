// Links to where a run's work landed on GitHub. The engine checks every URL against the run's
// repositories before it reaches the page, so this renders only what the API vouched for.
import type { StepPullRequest } from "@factory/contracts";
import { ExternalLink } from "./ExternalLink.tsx";

export function PullRequestLinks({ pullRequest }: { pullRequest: StepPullRequest | null }) {
	if (!pullRequest) return null;
	const { url, mergeCommitSha, mergeCommitUrl } = pullRequest;
	return (
		<>
			{" · "}
			<ExternalLink href={url}>Pull request #{url.split("/").at(-1)}</ExternalLink>
			{mergeCommitSha && mergeCommitUrl && (
				<>
					{" · merged as "}
					<ExternalLink href={mergeCommitUrl}>
						<code>{mergeCommitSha.slice(0, 12)}</code>
					</ExternalLink>
				</>
			)}
		</>
	);
}
