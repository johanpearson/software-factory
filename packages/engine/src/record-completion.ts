import type { JobResult } from "@factory/contracts";
import { recordArtefacts } from "./artefact-binding.ts";
import type { Tx } from "./context.ts";
import { event } from "./run-event.ts";

/** Records what a completed step committed, before it closes, so an approval it leads to can bind these. */
export async function recordCompletion(
	tx: Tx,
	where: { runId: string; stepRunId: string },
	reported: JobResult,
): Promise<void> {
	if (reported.status !== "completed") return;
	const { runId, stepRunId } = where;
	await recordArtefacts(tx.db, runId, stepRunId, reported.artefacts);
	if (reported.artefacts.length === 0) return;
	await event(tx.db, {
		runId,
		stepRunId,
		type: "artefacts.recorded",
		payload: {
			artefacts: reported.artefacts.map((a) => ({
				type: a.type,
				path: a.path,
				commitSha: a.commitSha,
			})),
		},
	});
}
