import { approval } from "@factory/db";
import { eq } from "drizzle-orm";
import { audit } from "./audit.ts";
import { type Db, SYSTEM } from "./context.ts";

/** Marks a pending approval whose time ran out. Nobody can decide it after this. */
export async function expireApproval(db: Db, approvalId: string): Promise<void> {
	await db.update(approval).set({ status: "expired" }).where(eq(approval.id, approvalId));
	await audit(db, SYSTEM, {
		action: "approval.expired",
		subjectType: "approval",
		subjectId: approvalId,
		data: {},
	});
}
