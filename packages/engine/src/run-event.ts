import { runEvent } from "@factory/db";
import type { Db } from "./context.ts";

export interface RunEventEntry {
	runId: string;
	/** Null for events about the run itself. */
	stepRunId: string | null;
	type: string;
	payload: object;
}

export function event(db: Db, entry: RunEventEntry) {
	return db.insert(runEvent).values(entry);
}
