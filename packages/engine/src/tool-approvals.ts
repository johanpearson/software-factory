// Approvals a running session asks for when it wants a tool its profile does not pre-approve.

import type { ToolApprovalRequest, ToolApprovalStatus } from "@factory/contracts";
import { approval } from "@factory/db";
import { and, eq, sql } from "drizzle-orm";
import { expireApproval } from "./approval-expiry.ts";
import { audit } from "./audit.ts";
import type { Actor, EngineContext } from "./context.ts";
import { NotFoundError } from "./errors.ts";
import { liveLease } from "./lease-guard.ts";
import { event } from "./run-event.ts";
import { requireRunId } from "./step-run-owner.ts";
import { transaction } from "./unit-of-work.ts";

/** How long an operator has to answer a tool request before the session gives up. */
const TOOL_APPROVAL_TTL_SECONDS = 30 * 60;

function isOverdue(row: { status: string; expiresAt: Date | null }, now: Date): boolean {
	return row.status === "pending" && row.expiresAt !== null && row.expiresAt <= now;
}

function toStatus(row: {
	id: string;
	status: string;
	decisionReason: string | null;
}): ToolApprovalStatus {
	return { approvalId: row.id, status: row.status, decisionReason: row.decisionReason };
}

/**
 * A session asks to use a tool its profile does not pre-approve. This only creates the
 * approval; nothing here, and no worker credential, can decide it. The approval hangs off
 * the run, not the step, because deciding a step-bound approval completes the step.
 */
export function requestToolApproval(
	ctx: EngineContext,
	holder: { stepRunId: string; workerId: string },
	input: ToolApprovalRequest,
): Promise<ToolApprovalStatus> {
	const { stepRunId, workerId } = holder;
	const actor: Actor = { type: "worker", id: workerId };
	return transaction(ctx, async ({ db }) => {
		await liveLease(ctx, db, holder);
		const runId = await requireRunId(db, stepRunId);
		const [created] = await db
			.insert(approval)
			.values({
				kind: "sensitive_permission",
				risk: input.risk,
				requestedAction: `${input.tool}: ${input.summary}`,
				reason: `The agent session asked to use ${input.tool}, which its tool profile does not pre-approve.`,
				context: { stepRunId, tool: input.tool, workerId },
				runId: runId,
				expiresAt: new Date(ctx.now().getTime() + TOOL_APPROVAL_TTL_SECONDS * 1000),
			})
			.returning({ id: approval.id });
		if (!created) throw new Error("approval insert returned nothing");
		await event(db, {
			runId: runId,
			stepRunId,
			type: "approval.requested",
			payload: { approvalId: created.id, tool: input.tool },
		});
		await audit(db, actor, {
			action: "approval.requested",
			subjectType: "approval",
			subjectId: created.id,
			data: { kind: "sensitive_permission", risk: input.risk, tool: input.tool },
		});
		return toStatus({ id: created.id, status: "pending", decisionReason: null });
	});
}

/** What the operator decided about a tool request. Only the requesting step may ask. */
export function getToolApproval(
	ctx: EngineContext,
	holder: { stepRunId: string; workerId: string },
	approvalId: string,
): Promise<ToolApprovalStatus> {
	return transaction(ctx, async ({ db }) => {
		await liveLease(ctx, db, holder);
		const [row] = await db
			.select()
			.from(approval)
			.where(
				and(
					eq(approval.id, approvalId),
					sql`${approval.context}->>'stepRunId' = ${holder.stepRunId}`,
				),
			)
			.for("update");
		if (!row) throw new NotFoundError(`no approval ${approvalId} for this step`);
		if (isOverdue(row, ctx.now())) {
			await expireApproval(db, row.id);
			return toStatus({ ...row, status: "expired" });
		}
		return toStatus(row);
	});
}
