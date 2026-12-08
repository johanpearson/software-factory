import { stepRun } from "@factory/db";
import { eq } from "drizzle-orm";
import type { Db } from "./context.ts";
import { NotFoundError } from "./errors.ts";

/** The run a step run belongs to, or undefined when there is no such step run. */
export async function findRunId(db: Db, stepRunId: string): Promise<string | undefined> {
	const [row] = await db
		.select({ runId: stepRun.runId })
		.from(stepRun)
		.where(eq(stepRun.id, stepRunId));
	return row?.runId;
}

export async function requireRunId(db: Db, stepRunId: string): Promise<string> {
	const runId = await findRunId(db, stepRunId);
	if (!runId) throw new NotFoundError(`no step run ${stepRunId}`);
	return runId;
}
