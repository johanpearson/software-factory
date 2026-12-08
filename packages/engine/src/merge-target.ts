import { MergeStep } from "@factory/contracts";
import { approvedCommit } from "./approved-commit.ts";
import type { Db } from "./context.ts";

/**
 * For a merge step, the commit its approval covers; the worker merges only a pull request that
 * ends there. Other steps have none. A merge step with no approved commit still leases, with
 * `null`, so the worker can fail it with a reason instead of the job sitting unreadable.
 */
export async function mergeTargetFor(
	db: Db,
	lease: { runId: string; step: unknown },
): Promise<{ approvedCommit: string | null } | undefined> {
	const step = MergeStep.safeParse(lease.step);
	if (!step.success) return undefined;
	return {
		approvedCommit: await approvedCommit(db, { runId: lease.runId, stepKey: step.data.approval }),
	};
}
