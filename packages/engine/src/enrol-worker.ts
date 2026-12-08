import type { EnrolWorkerRequest, EnrolWorkerResponse } from "@factory/contracts";
import { audit } from "./audit.ts";
import type { EngineContext } from "./context.ts";
import { transaction } from "./unit-of-work.ts";
import { enrol } from "./workers.ts";

/** Spends a code and returns the worker's token. The caller has no identity before this. */
export function enrolWorker(
	ctx: EngineContext,
	input: EnrolWorkerRequest,
): Promise<EnrolWorkerResponse> {
	return transaction(ctx, async ({ db }) => {
		const created = await enrol(db, ctx.now(), input);
		await audit(
			db,
			{ type: "worker", id: created.workerId },
			{
				action: "worker.enrolled",
				subjectType: "worker",
				subjectId: created.workerId,
				data: { name: input.name },
			},
		);
		return created;
	});
}
