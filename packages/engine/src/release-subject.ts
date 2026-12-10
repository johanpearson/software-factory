// When a run fails or is cancelled, the idea or product it was working on goes back to the state
// it was started from, so the operator can start it again (issue #182). Approve and reject are
// handled at the decision (assessment-outcome.ts, product-outcome.ts); this covers the runs that
// end without one.
import { idea, product } from "@factory/db";
import { and, eq } from "drizzle-orm";
import { audit } from "./audit.ts";
import { type Db, SYSTEM } from "./context.ts";

export interface EndedRun {
	runId: string;
	status: "succeeded" | "failed" | "rejected" | "cancelled";
	now: Date;
}

async function releaseIdea(db: Db, run: EndedRun) {
	const [released] = await db
		.update(idea)
		.set({ status: "captured", updatedAt: run.now })
		.where(and(eq(idea.assessmentRunId, run.runId), eq(idea.status, "assessing")))
		.returning({ id: idea.id });
	return released ? { subjectType: "idea", subjectId: released.id, status: "captured" } : null;
}

async function releaseProduct(db: Db, run: EndedRun) {
	const [released] = await db
		.update(product)
		.set({ status: "draft", updatedAt: run.now })
		.where(and(eq(product.defineRunId, run.runId), eq(product.status, "defining")))
		.returning({ id: product.id });
	return released ? { subjectType: "product", subjectId: released.id, status: "draft" } : null;
}

/** Hands the subject back when the run failed or was cancelled; does nothing for other endings. */
export async function releaseSubject(db: Db, run: EndedRun): Promise<void> {
	if (run.status !== "failed" && run.status !== "cancelled") return;
	// A run works on at most one subject: an assessment on an idea, a definition on a product.
	const released = (await releaseIdea(db, run)) ?? (await releaseProduct(db, run));
	if (!released) return;
	const { status, ...subject } = released;
	await audit(db, SYSTEM, {
		action: `${subject.subjectType}.released`,
		...subject,
		data: { runId: run.runId, runStatus: run.status, status },
	});
}
