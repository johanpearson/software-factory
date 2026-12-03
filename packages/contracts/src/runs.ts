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
	"cancelled",
]);
export type RunStatus = z.infer<typeof RunStatus>;

export const ListRunsQuery = z.strictObject({
	status: RunStatus.optional(),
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
});
export type RunSummary = z.infer<typeof RunSummary>;

export const StepRunView = z.object({
	id: z.uuid(),
	stepKey: z.string(),
	status: z.string(),
	attempt: z.int(),
	error: z.string().nullable(),
	// What the worker reported, for example the agent's final message as { result }.
	output: z.unknown().nullable(),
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
});
export type RunDetail = z.infer<typeof RunDetail>;
