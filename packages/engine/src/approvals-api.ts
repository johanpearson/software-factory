// The engine's approval commands and queries, including the tool approvals a worker asks for.

import type {
	ApprovalView,
	CreateApprovalRequest,
	DecideApprovalRequest,
	ToolApprovalRequest,
	ToolApprovalStatus,
} from "@factory/contracts";
import { approval } from "@factory/db";
import { eq } from "drizzle-orm";
import { decideApproval } from "./approval-decision.ts";
import { loadApprovals } from "./approval-loading.ts";
import type { DecisionResult } from "./approval-types.ts";
import type { Actor, EngineContext, StepHolder } from "./context.ts";
import { createApproval } from "./create-approval.ts";
import { NotFoundError } from "./errors.ts";
import { getToolApproval, requestToolApproval } from "./tool-approvals.ts";
import { read, transaction } from "./unit-of-work.ts";

export class ApprovalsApi {
	readonly #ctx: EngineContext;

	constructor(ctx: EngineContext) {
		this.#ctx = ctx;
	}

	create(input: CreateApprovalRequest, actor: Actor): Promise<ApprovalView> {
		return transaction(this.#ctx, (tx) => createApproval(this.#ctx, tx, input, actor));
	}

	list(filter: { status?: string } = {}): Promise<ApprovalView[]> {
		return read(this.#ctx, (db) =>
			loadApprovals(db, filter.status ? eq(approval.status, filter.status) : undefined),
		);
	}

	async get(approvalId: string): Promise<ApprovalView> {
		const [view] = await read(this.#ctx, (db) => loadApprovals(db, eq(approval.id, approvalId)));
		if (!view) throw new NotFoundError(`no approval ${approvalId}`);
		return view;
	}

	decide(approvalId: string, input: DecideApprovalRequest, actor: Actor): Promise<DecisionResult> {
		return decideApproval(this.#ctx, { approvalId, input }, actor);
	}

	requestTool(holder: StepHolder, input: ToolApprovalRequest): Promise<ToolApprovalStatus> {
		return requestToolApproval(this.#ctx, holder, input);
	}

	getTool(holder: StepHolder, approvalId: string): Promise<ToolApprovalStatus> {
		return getToolApproval(this.#ctx, holder, approvalId);
	}
}
