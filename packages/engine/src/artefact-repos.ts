// The repositories artefacts may live in (#207). A worker reports the repo of what it committed;
// checking it here, before anything is written, means every reader of `artefact.repo` can trust it.
import type { JobResult } from "@factory/contracts";
import { ArtefactVerificationError } from "./artefact-verification-error.ts";

/**
 * The allow list, as "owner/name". Undefined leaves repositories unchecked; only tests and one-off
 * tools that never record artefacts build an engine without one. Matching is exact, like the
 * reader's (`GitHubArtefacts`), so a row is never kept that reading would refuse.
 */
export type ArtefactRepos = ReadonlySet<string> | undefined;

function unconfigured(allowed: ArtefactRepos, refs: readonly { repo: string }[]): string[] {
	if (!allowed) return [];
	return [...new Set(refs.map((r) => r.repo))].filter((repo) => !allowed.has(repo));
}

const describe = (repos: readonly string[]) =>
	`artefacts reported in ${repos.join(", ")}, which ${repos.length === 1 ? "is" : "are"} not configured for artefacts`;

/**
 * A completed report that names a repository outside the allow list fails the step instead of
 * recording it. A retry would report the same repository, so it does not spend an attempt.
 */
export function refuseUnconfiguredRepos(allowed: ArtefactRepos, result: JobResult): JobResult {
	if (result.status !== "completed") return result;
	const refused = unconfigured(allowed, result.artefacts);
	if (refused.length === 0) return result;
	return { status: "failed", error: describe(refused), retryable: false };
}

/** Throws before an approval is bound to an artefact in a repository outside the allow list. */
export function assertConfiguredRepos(
	allowed: ArtefactRepos,
	refs: readonly { repo: string }[],
): void {
	const refused = unconfigured(allowed, refs);
	if (refused.length > 0) throw new ArtefactVerificationError(describe(refused));
}
