// Read-only run queries for the dashboard. Like approvals.ts, these take an open `Db`.
import {
	branchOwners,
	type RunDetail,
	type RunSummary,
	WorkflowDefinition,
} from "@factory/contracts";
import {
	approval,
	approvalArtefact,
	artefact,
	runEvent,
	type schema,
	stepRun,
	workflowDefinition,
	workflowRun,
} from "@factory/db";
import { asc, desc, eq, or, type SQL } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { type RunLinkPolicy, runRepositories, stepPullRequest } from "./run-links.ts";

type Db = NodePgDatabase<typeof schema>;

const iso = (d: Date | null) => d?.toISOString() ?? null;

export async function loadRuns(
	db: Db,
	options: { where?: SQL; limit: number },
): Promise<RunSummary[]> {
	const rows = await db
		.select({ run: workflowRun, key: workflowDefinition.key, version: workflowDefinition.version })
		.from(workflowRun)
		.innerJoin(workflowDefinition, eq(workflowDefinition.id, workflowRun.definitionId))
		.where(options.where)
		.orderBy(desc(workflowRun.createdAt), desc(workflowRun.id))
		.limit(options.limit);
	return rows.map(({ run, key, version }) => ({
		id: run.id,
		definitionKey: key,
		definitionVersion: version,
		status: run.status as RunSummary["status"],
		currentStepKey: run.currentStepKey,
		error: run.error,
		createdAt: run.createdAt.toISOString(),
		finishedAt: iso(run.finishedAt),
		archivedAt: iso(run.archivedAt),
	}));
}

/** Each branch's parallel step, for the steps of the run's pinned definition. */
async function parallelOwners(db: Db, runId: string): Promise<Map<string, string>> {
	const [row] = await db
		.select({ definition: workflowDefinition.definition })
		.from(workflowRun)
		.innerJoin(workflowDefinition, eq(workflowDefinition.id, workflowRun.definitionId))
		.where(eq(workflowRun.id, runId));
	return row ? branchOwners(WorkflowDefinition.parse(row.definition).steps) : new Map();
}

/** Returns null when the run does not exist. Links go only to repositories the policy allows. */
export async function loadRunDetail(
	db: Db,
	runId: string,
	links: RunLinkPolicy,
): Promise<RunDetail | null> {
	const [run] = await loadRuns(db, { where: eq(workflowRun.id, runId), limit: 1 });
	if (!run) return null;

	const steps = await db
		.select()
		.from(stepRun)
		.where(eq(stepRun.runId, runId))
		.orderBy(asc(stepRun.createdAt), asc(stepRun.attempt));
	const owners = await parallelOwners(db, runId);
	const events = await db
		.select()
		.from(runEvent)
		.where(eq(runEvent.runId, runId))
		.orderBy(asc(runEvent.id));
	// Bound to the run directly, or through one of its approvals (the usual route today).
	const artefacts = await db
		.selectDistinct({
			type: artefact.type,
			repo: artefact.repo,
			path: artefact.path,
			commitSha: artefact.commitSha,
			contentHash: artefact.contentHash,
			title: artefact.title,
		})
		.from(artefact)
		.leftJoin(approvalArtefact, eq(approvalArtefact.artefactId, artefact.id))
		.leftJoin(approval, eq(approval.id, approvalArtefact.approvalId))
		.where(or(eq(artefact.runId, runId), eq(approval.runId, runId)))
		.orderBy(artefact.repo, artefact.path, artefact.commitSha);
	const repositories = runRepositories(artefacts, links);

	return {
		run,
		steps: steps.map((s) => ({
			id: s.id,
			stepKey: s.stepKey,
			branchOf: owners.get(s.stepKey) ?? null,
			status: s.status,
			attempt: s.attempt,
			error: s.error,
			output: s.output,
			pullRequest: stepPullRequest(s.output, repositories),
			startedAt: iso(s.startedAt),
			finishedAt: iso(s.finishedAt),
		})),
		events: events.map((e) => ({
			id: e.id,
			stepRunId: e.stepRunId,
			type: e.type,
			// Written by the engine as objects; a non-object would be a bug, not user input.
			payload: e.payload as Record<string, unknown>,
			occurredAt: e.occurredAt.toISOString(),
		})),
		artefacts,
		repositories,
	};
}
