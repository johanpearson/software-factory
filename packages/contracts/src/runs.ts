// Read models for the dashboard's run list and run detail (issue #12).
import { z } from "zod";
import { ArtefactRef } from "./approvals.ts";

export const RunStatus = z.enum([
	"pending",
	"running",
	"waiting_approval",
	"cancelling",
	"succeeded",
	"failed",
	"rejected",
	"cancelled",
]);
export type RunStatus = z.infer<typeof RunStatus>;

export const ListRunsQuery = z.strictObject({
	status: RunStatus.optional(),
	// Archived runs are tidied away, so they stay hidden unless asked for.
	archived: z.enum(["hide", "show"]).default("hide"),
	limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type ListRunsQuery = z.infer<typeof ListRunsQuery>;

export const RunSummary = z.object({
	id: z.uuid(),
	definitionKey: z.string(),
	definitionVersion: z.int(),
	status: RunStatus,
	currentStepKey: z.string().nullable(),
	error: z.string().nullable(),
	createdAt: z.iso.datetime(),
	finishedAt: z.iso.datetime().nullable(),
	archivedAt: z.iso.datetime().nullable(),
});
export type RunSummary = z.infer<typeof RunSummary>;

/** `applied: false` means there was nothing to do, such as a run that is already archived. */
export const ArchiveRunResponse = z.union([
	z.object({ applied: z.literal(true) }),
	z.object({ applied: z.literal(false), reason: z.string() }),
]);
export type ArchiveRunResponse = z.infer<typeof ArchiveRunResponse>;

/**
 * A pull request a step opened or merged, read from its output. The engine passes on only
 * github.com links into a repository the run's artefacts live in, so the page can link to them.
 */
export const StepPullRequest = z.object({
	url: z.url(),
	mergeCommitSha: z
		.string()
		.regex(/^[0-9a-f]{40}$/)
		.nullable(),
	mergeCommitUrl: z.url().nullable(),
});
export type StepPullRequest = z.infer<typeof StepPullRequest>;

/** A repository the run's artefacts live in, as "owner/name" and its github.com page. */
export const RunRepository = z.object({ name: z.string(), url: z.url() });
export type RunRepository = z.infer<typeof RunRepository>;

export const StepRunView = z.object({
	id: z.uuid(),
	stepKey: z.string(),
	// The parallel step this step runs as a branch of, so the page can show the branches together.
	branchOf: z.string().nullable(),
	status: z.string(),
	attempt: z.int(),
	error: z.string().nullable(),
	// What the worker reported, for example the agent's final message as { result }.
	output: z.unknown().nullable(),
	pullRequest: StepPullRequest.nullable(),
	startedAt: z.iso.datetime().nullable(),
	finishedAt: z.iso.datetime().nullable(),
});
export type StepRunView = z.infer<typeof StepRunView>;

export const RunEventView = z.object({
	id: z.number().int(),
	stepRunId: z.uuid().nullable(),
	type: z.string(),
	payload: z.record(z.string(), z.unknown()),
	occurredAt: z.iso.datetime(),
});
export type RunEventView = z.infer<typeof RunEventView>;

export const RunDetail = z.object({
	run: RunSummary,
	steps: z.array(StepRunView),
	events: z.array(RunEventView),
	artefacts: z.array(ArtefactRef.extend({ title: z.string().nullable() })),
	repositories: z.array(RunRepository),
});
export type RunDetail = z.infer<typeof RunDetail>;

/** Start a run on a definition. `version` defaults to the latest. */
export const StartRunRequest = z.strictObject({
	definitionKey: z.string().min(1).max(200),
	version: z.int().positive().optional(),
	// What the workflow's steps may read, for example the idea id.
	context: z.record(z.string(), z.unknown()).default({}),
});
export type StartRunRequest = z.infer<typeof StartRunRequest>;

export const StartRunResponse = z.object({ runId: z.uuid() });
export type StartRunResponse = z.infer<typeof StartRunResponse>;
