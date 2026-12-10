// Reads approvals as the API shows them: the row, what is bound to it, and what its producer said.
import type { ApprovalView } from "@factory/contracts";
import { approval, approvalArtefact, artefact, type schema, stepRun } from "@factory/db";
import { desc, eq, type SQL, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { boundArtefacts } from "./artefact-queries.ts";

type Db = NodePgDatabase<typeof schema>;

// Only a pull request on github.com may reach the card, which renders it as a link. The worker
// writes the URL, but the output is free-form JSON, so the shape is checked here.
const PULL_REQUEST_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/;

// Newest finished step run first. One still running has no finish time and sorts last.
const LAST_FINISHED_FIRST = [
	sql`${stepRun.finishedAt} desc nulls last`,
	desc(stepRun.createdAt),
	desc(stepRun.id),
];

/**
 * The output of the step run that produced an approval's artefacts. A gate can bind several
 * producers (product.define binds prd, personas and scope); the last to finish wrote for the
 * decision, so its output wins. The id breaks ties so the choice is stable.
 */
async function lastProducerOutput(db: Db, approvalId: string): Promise<unknown> {
	const [row] = await db
		.select({ output: stepRun.output })
		.from(approvalArtefact)
		.innerJoin(artefact, eq(artefact.id, approvalArtefact.artefactId))
		.innerJoin(stepRun, eq(stepRun.id, artefact.stepRunId))
		.where(eq(approvalArtefact.approvalId, approvalId))
		.orderBy(...LAST_FINISHED_FIRST)
		.limit(1);
	return row?.output;
}

/** What a producer reported, as the card shows it. */
function producerReport(stepOutput: unknown): {
	agentMessage: string | null;
	pullRequestUrl: string | null;
} {
	const output = (stepOutput ?? {}) as { result?: unknown; pullRequestUrl?: unknown };
	return {
		agentMessage: typeof output.result === "string" && output.result !== "" ? output.result : null,
		pullRequestUrl:
			typeof output.pullRequestUrl === "string" && PULL_REQUEST_URL.test(output.pullRequestUrl)
				? output.pullRequestUrl
				: null,
	};
}

export async function loadApprovals(db: Db, where?: SQL): Promise<ApprovalView[]> {
	const rows = await db
		.select()
		.from(approval)
		.where(where)
		.orderBy(desc(approval.requestedAt), desc(approval.id));
	return Promise.all(
		rows.map(async (row) => ({
			id: row.id,
			kind: row.kind as ApprovalView["kind"],
			status: row.status,
			risk: row.risk as ApprovalView["risk"],
			requestedAction: row.requestedAction,
			reason: row.reason,
			diffSummary: row.diffSummary,
			riskNotes: row.riskNotes as string[],
			runId: row.runId,
			stepRunId: row.stepRunId,
			decisionReason: row.decisionReason,
			approver: row.approver,
			requestedAt: row.requestedAt.toISOString(),
			decidedAt: row.decidedAt?.toISOString() ?? null,
			expiresAt: row.expiresAt?.toISOString() ?? null,
			artefacts: await boundArtefacts(db, row.id),
			...producerReport(await lastProducerOutput(db, row.id)),
		})),
	);
}
