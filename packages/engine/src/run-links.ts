// Turns what steps reported into links the run page may show. Step output is free-form JSON that
// the worker writes, so nothing in it becomes a link until it is checked here.
import type { RunRepository, StepPullRequest } from "@factory/contracts";

const REPO_NAME = /^[\w.-]+\/[\w.-]+$/;
const PULL_REQUEST_URL = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/\d+$/;
const COMMIT_SHA = /^[0-9a-f]{40}$/;

const githubUrl = (repo: string) => `https://github.com/${repo}`;

/** The repositories the run page may link to, as "owner/name": the incubator today. */
export interface RunLinkPolicy {
	repos: readonly string[];
}

/**
 * The repositories a run's artefacts live in that the policy allows. The engine checks a reported
 * repo when it is recorded (#207), but an engine built without that list records any, and rows
 * from before the check remain, so the policy still decides what is linked.
 */
export function runRepositories(
	artefacts: readonly { repo: string }[],
	policy: RunLinkPolicy,
): RunRepository[] {
	const allowed = new Set(policy.repos.map((r) => r.toLowerCase()));
	const names = [...new Set(artefacts.map((a) => a.repo))].filter(
		(r) => REPO_NAME.test(r) && allowed.has(r.toLowerCase()),
	);
	return names.sort().map((name) => ({ name, url: githubUrl(name) }));
}

/** The run repository a pull request URL points into, if it is a github.com pull request. */
function repositoryOf(
	pullRequestUrl: unknown,
	repositories: readonly RunRepository[],
): RunRepository | undefined {
	if (typeof pullRequestUrl !== "string") return undefined;
	const repo = PULL_REQUEST_URL.exec(pullRequestUrl)?.[1]?.toLowerCase();
	// GitHub treats owner and name case-insensitively, so the worker's spelling may differ.
	return repositories.find((r) => r.name.toLowerCase() === repo);
}

const commitShaOf = (value: unknown) =>
	typeof value === "string" && COMMIT_SHA.test(value) ? value : null;

/** The pull request a step reported, if it points into one of the run's repositories. */
export function stepPullRequest(
	output: unknown,
	repositories: readonly RunRepository[],
): StepPullRequest | null {
	if (typeof output !== "object" || output === null) return null;
	const { pullRequestUrl, mergeCommitSha } = output as Record<string, unknown>;
	const repository = repositoryOf(pullRequestUrl, repositories);
	if (!repository) return null;
	const sha = commitShaOf(mergeCommitSha);
	return {
		url: pullRequestUrl as string,
		mergeCommitSha: sha,
		mergeCommitUrl: sha ? `${githubUrl(repository.name)}/commit/${sha}` : null,
	};
}
