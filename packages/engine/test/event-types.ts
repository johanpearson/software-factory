import type pg from "pg";

export async function eventTypes(db: pg.Client, runId: string): Promise<string[]> {
	const { rows } = await db.query<{ type: string }>(
		"select type from run_event where run_id = $1 order by id",
		[runId],
	);
	return rows.map((r) => r.type);
}
