import { approval } from "@factory/db";
import { eq } from "drizzle-orm";
import {
	type ApprovalRow,
	type Decision,
	type DecisionResult,
	isChanged,
} from "./approval-types.ts";
import { viewOf } from "./approval-view.ts";
import { bindArtefacts } from "./artefact-binding.ts";
import { audit } from "./audit.ts";
import type { Tx } from "./context.ts";
import { event } from "./run-event.ts";

function replacementOf(row: ApprovalRow) {
	return {
		kind: row.kind,
		risk: row.risk,
		requestedAction: row.requestedAction,
		reason: row.reason,
		context: row.context,
		diffSummary: row.diffSummary,
		riskNotes: row.riskNotes,
		runId: row.runId,
		stepRunId: row.stepRunId,
		expiresAt: row.expiresAt,
	};
}

/** Withdraws the approval and asks again at the content as it is now. */
export async function invalidate(
	tx: Tx,
	row: ApprovalRow,
	decision: Decision,
): Promise<DecisionResult> {
	const { db } = tx;
	const { approvalId, actor, bound } = decision;
	await db.update(approval).set({ status: "invalidated" }).where(eq(approval.id, approvalId));
	const [replacement] = await db
		.insert(approval)
		.values(replacementOf(row))
		.returning({ id: approval.id });
	if (!replacement) throw new Error("replacement approval insert returned nothing");
	// Re-bind to the new content. The commit is unknown to the engine, so the
	// resolver's hash doubles as the version marker until git integration lands.
	await bindArtefacts(
		db,
		replacement.id,
		bound.map((b) => ({
			...b.ref,
			commitSha: b.nowCommitSha ?? b.ref.commitSha,
			contentHash: b.nowHash,
		})),
	);
	if (row.runId) {
		const changed = bound.filter(isChanged).map((s) => `${s.ref.repo}:${s.ref.path}`);
		const where = { runId: row.runId, stepRunId: row.stepRunId };
		await event(db, {
			...where,
			type: "approval.invalidated",
			payload: { approvalId, replacementId: replacement.id, changed },
		});
		await event(db, {
			...where,
			type: "approval.requested",
			payload: { approvalId: replacement.id },
		});
	}
	await audit(db, actor, {
		action: "approval.invalidated",
		subjectType: "approval",
		subjectId: approvalId,
		data: { replacementId: replacement.id },
	});
	return {
		result: "invalidated",
		approval: await viewOf(tx, approvalId),
		replacement: await viewOf(tx, replacement.id),
	};
}
