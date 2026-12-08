import type pg from "pg";

export async function runRow(db: pg.Client, runId: string) {
	const { rows } = await db.query<{
		status: string;
		current_step_key: string;
		error: string | null;
	}>("select status, current_step_key, error from workflow_run where id = $1", [runId]);
	if (!rows[0]) throw new Error(`no run ${runId}`);
	return rows[0];
}
