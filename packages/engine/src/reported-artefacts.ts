import { AgentTaskStep, type JobResult } from "@factory/contracts";
import { stepRun } from "@factory/db";
import { eq } from "drizzle-orm";
import type { Db } from "./context.ts";

function mismatchProblems(declared: Set<string>, reported: Set<string>): string[] {
	const missing = [...declared].filter((t) => !reported.has(t));
	const unexpected = [...reported].filter((t) => !declared.has(t));
	return [
		missing.length > 0 ? `no artefact reported for ${missing.join(", ")}` : null,
		unexpected.length > 0 ? `undeclared artefact types ${unexpected.join(", ")}` : null,
	].filter((p) => p !== null);
}

/**
 * A worker that says it finished a step that declares `produces` must also say what it
 * committed, one artefact type per declaration and no others. Otherwise an approval bound to
 * this step would bind nothing. A mismatch fails the step instead of completing it.
 */
export async function checkReportedArtefacts(
	db: Db,
	stepRunId: string,
	result: JobResult,
): Promise<JobResult> {
	if (result.status !== "completed") return result;
	const [row] = await db
		.select({ input: stepRun.input })
		.from(stepRun)
		.where(eq(stepRun.id, stepRunId));
	const step = AgentTaskStep.safeParse(row?.input);
	if (!step.success) return result;
	const declared = new Set(step.data.produces.map((p) => p.type));
	const reported = new Set(result.artefacts.map((a) => a.type));
	const problems = mismatchProblems(declared, reported);
	if (problems.length === 0) return result;
	// Retrying would repeat the same mismatch, so do not spend an attempt.
	return {
		status: "failed",
		error: `the worker's report does not match the step's produces: ${problems.join("; ")}`,
		retryable: false,
	};
}
