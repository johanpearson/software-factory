import { stepRun } from "@factory/db";
import { and, desc, eq } from "drizzle-orm";
import { bindArtefacts } from "./artefact-binding.ts";
import { artefactsOfStepRun } from "./artefact-queries.ts";
import type { Db } from "./context.ts";

export interface BindTarget {
	approvalId: string;
	runId: string;
	approvalStep: string;
	/** The steps to bind, in definition order. */
	binds: readonly string[];
}

/** What the step's latest successful attempt committed; empty if it has none. */
async function committedBy(db: Db, runId: string, stepKey: string) {
	const [source] = await db
		.select({ id: stepRun.id })
		.from(stepRun)
		.where(
			and(eq(stepRun.runId, runId), eq(stepRun.stepKey, stepKey), eq(stepRun.status, "succeeded")),
		)
		.orderBy(desc(stepRun.attempt))
		.limit(1);
	return source ? artefactsOfStepRun(db, source.id) : [];
}

/**
 * Binds an approval to what each named step's latest successful attempt committed. Fails the
 * transition, and so the step that led here, if any step has nothing to bind: an approval that
 * claims to cover a document but covers none would be worse than no approval.
 */
export async function bindToStep(db: Db, target: BindTarget): Promise<void> {
	const { approvalId, runId, approvalStep, binds } = target;
	for (const bind of binds) {
		const refs = await committedBy(db, runId, bind);
		if (refs.length === 0) {
			throw new Error(
				`approval step "${approvalStep}" is bound to "${bind}", which recorded no artefacts`,
			);
		}
		await bindArtefacts(db, approvalId, refs);
	}
}
