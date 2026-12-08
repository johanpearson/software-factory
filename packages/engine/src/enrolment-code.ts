import { audit } from "./audit.ts";
import type { Actor, EngineContext } from "./context.ts";
import { requireOperator } from "./permissions.ts";
import { transaction } from "./unit-of-work.ts";
import { DEFAULT_ENROLMENT_TTL_SECONDS, insertEnrolmentCode } from "./workers.ts";

/** The operator creates a one-time code and hands it to the worker host. */
export async function createEnrolmentCode(
	ctx: EngineContext,
	actor: Actor,
	ttlSeconds = DEFAULT_ENROLMENT_TTL_SECONDS,
): Promise<{ code: string; expiresAt: Date }> {
	requireOperator(actor, "create enrolment codes");
	return transaction(ctx, async ({ db }) => {
		const created = await insertEnrolmentCode(db, ctx.now(), ttlSeconds);
		await audit(db, actor, {
			action: "worker.enrolment_code_created",
			subjectType: "worker",
			subjectId: "-",
			data: { expiresAt: created.expiresAt.toISOString() },
		});
		return created;
	});
}
