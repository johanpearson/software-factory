import type { EngineContext } from "./context.ts";

/** Outside any transaction on purpose: it must not add a worker-row lock to lease paths. */
export async function touchWorker(ctx: EngineContext, workerId: string): Promise<void> {
	await ctx.pool.query("update worker set last_heartbeat_at = $2 where id = $1", [
		workerId,
		ctx.now(),
	]);
}
