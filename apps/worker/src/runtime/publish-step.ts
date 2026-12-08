import type { JobLease, JobResult } from "@factory/contracts";
import type { Logger } from "@factory/secrets";
import { checkArtefacts } from "./artefact-checks.ts";
import { foundArtefacts } from "./produces.ts";
import type { ArtefactPublisher, PublishResult } from "./publish-artefacts.ts";
import type { ExpandedStep } from "./run-agent.ts";
import { failed } from "./session-result.ts";

export type CompletedResult = Extract<JobResult, { status: "completed" }>;

export interface PublishWork {
	lease: JobLease;
	/** Commits and pushes the declared files. Without one, a step that declares artefacts fails. */
	publisher?: ArtefactPublisher;
	step: ExpandedStep;
	worktree: { path: string; branch: string };
	result: CompletedResult;
}

/** Checks the files the agent claims, then has the worker commit them as the evidence. */
export async function publishStep(work: PublishWork, log: Logger): Promise<JobResult> {
	const { lease, publisher, step, worktree, result } = work;
	const defects = checkArtefacts(worktree.path, foundArtefacts(worktree.path, step.produces));
	if (defects.length > 0) return failed(`an artefact is not valid: ${defects.join("; ")}`, true);
	if (!publisher) {
		return failed("the step declares artefacts but this worker has no incubator configured", false);
	}
	try {
		const published = await publisher.publish({
			worktree: worktree.path,
			branch: worktree.branch,
			runId: lease.runId,
			stepKey: lease.stepKey,
			produces: step.produces,
		});
		return withPublished(result, published, log);
	} catch (err) {
		// Usually the network or GitHub; the files are still in the worktree for the retry.
		return failed(
			`could not publish the artefacts: ${err instanceof Error ? err.message : String(err)}`,
			true,
		);
	}
}

function withPublished(result: CompletedResult, published: PublishResult, log: Logger): JobResult {
	if (published.leftOut.length > 0) {
		log.warn({ leftOut: published.leftOut }, "files outside the declared paths were not committed");
	}
	if (published.pullRequestError) {
		// The document is pushed and recorded, so this is not worth failing the step for.
		log.warn({ reason: published.pullRequestError }, "could not open the pull request");
	}
	return {
		...result,
		artefacts: published.artefacts,
		output: {
			...(result.output as Record<string, unknown>),
			...(published.pullRequestUrl ? { pullRequestUrl: published.pullRequestUrl } : {}),
		},
	};
}
