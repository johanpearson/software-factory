import { workflowRun } from "@factory/db";
import { eq } from "drizzle-orm";
import type { Db } from "./context.ts";
import type { FetchedJob } from "./next-job.ts";
import { revisionRequestFor } from "./revision.ts";

export async function runContextFor(db: Db, job: FetchedJob): Promise<Record<string, unknown>> {
	const [run] = await db
		.select({ context: workflowRun.context })
		.from(workflowRun)
		.where(eq(workflowRun.id, job.runId));
	const runContext = (run?.context ?? {}) as Record<string, unknown>;
	const revision = await revisionRequestFor(db, job.runId, job.stepRunId);
	return revision ? { revision, ...runContext } : runContext;
}
