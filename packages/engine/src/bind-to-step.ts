import { stepRun } from "@factory/db";
import { and, desc, eq } from "drizzle-orm";
import { bindArtefacts } from "./artefact-binding.ts";
import { artefactsOfStepRun } from "./artefact-queries.ts";
import type { Db } from "./context.ts";

export interface BindTarget {
	approvalId: string;
	runId: string;
	approvalStep: string;
	bind: string;
}

/**
 * Binds an approval to what the named step's latest successful attempt committed. Fails the
 * transition, and so the step that led here, if there is nothing to bind: an approval that
 * claims to cover a document but covers none would be worse than no approval.
 */
export async function bindToStep(db: Db, target: BindTarget): Promise<void> {
	const { approvalId, runId, approvalStep, bind } = target;
	const [source] = await db
		.select({ id: stepRun.id })
		.from(stepRun)
		.where(
			and(eq(stepRun.runId, runId), eq(stepRun.stepKey, bind), eq(stepRun.status, "succeeded")),
		)
		.orderBy(desc(stepRun.attempt))
		.limit(1);
	const refs = source ? await artefactsOfStepRun(db, source.id) : [];
	if (refs.length === 0) {
		throw new Error(
			`approval step "${approvalStep}" is bound to "${bind}", which recorded no artefacts`,
		);
	}
	await bindArtefacts(db, approvalId, refs);
}
