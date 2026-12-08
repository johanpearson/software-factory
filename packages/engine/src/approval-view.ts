import type { ApprovalView } from "@factory/contracts";
import { approval } from "@factory/db";
import { eq } from "drizzle-orm";
import { loadApprovals } from "./approval-loading.ts";
import type { Tx } from "./context.ts";

export async function viewOf(tx: Tx, approvalId: string): Promise<ApprovalView> {
	const [view] = await loadApprovals(tx.db, eq(approval.id, approvalId));
	if (!view) throw new Error("approval vanished inside its transaction");
	return view;
}
