import type pg from "pg";

export async function agentJob(db: pg.Client, stepRunId: string) {
	const { rows } = await db.query<{ state: string; start_after: Date }>(
		"select state, start_after from pgboss.job where name = 'agent_task' and id = $1",
		[stepRunId],
	);
	return rows[0];
}
