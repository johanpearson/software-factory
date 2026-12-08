import type { WorkerView } from "@factory/contracts";
import { type schema, worker } from "@factory/db";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";

type Db = NodePgDatabase<typeof schema>;

export async function listWorkerViews(db: Db): Promise<WorkerView[]> {
	const rows = await db.select().from(worker).orderBy(worker.enrolledAt);
	return rows.map((w) => ({
		id: w.id,
		name: w.name,
		capabilities: w.capabilities as Record<string, unknown>,
		enrolledAt: w.enrolledAt.toISOString(),
		lastHeartbeatAt: w.lastHeartbeatAt?.toISOString() ?? null,
		revokedAt: w.revokedAt?.toISOString() ?? null,
	}));
}
