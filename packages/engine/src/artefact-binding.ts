// Writes artefact rows and their links to approvals and step runs. The engine owns the
// transactions, so these take an open `Db` and never start one.
import type { ArtefactRef } from "@factory/contracts";
import { approvalArtefact, artefact, type schema } from "@factory/db";
import { and, eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { ArtefactVerificationError } from "./artefact-verification-error.ts";

type Db = NodePgDatabase<typeof schema>;

function hashMismatch(ref: ArtefactRef): ArtefactVerificationError {
	return new ArtefactVerificationError(
		`${ref.repo}:${ref.path}@${ref.commitSha} is already recorded with a different content hash`,
	);
}

export async function bindArtefacts(db: Db, approvalId: string, refs: ArtefactRef[]) {
	for (const ref of refs) {
		const inserted = await db
			.insert(artefact)
			// Named fields, not `ref`: a ref read back from the database carries its row id, and
			// inserting that would collide with the row it came from.
			.values({
				type: ref.type,
				repo: ref.repo,
				path: ref.path,
				commitSha: ref.commitSha,
				contentHash: ref.contentHash,
				ref: ref.ref ?? null,
			})
			.onConflictDoNothing()
			.returning({ id: artefact.id });
		let artefactId = inserted[0]?.id;
		if (!artefactId) {
			const [existing] = await db
				.select({ id: artefact.id, contentHash: artefact.contentHash })
				.from(artefact)
				.where(
					and(
						eq(artefact.repo, ref.repo),
						eq(artefact.path, ref.path),
						eq(artefact.commitSha, ref.commitSha),
					),
				);
			// One commit has one content; a different hash means the caller is wrong or lying.
			if (!existing || existing.contentHash !== ref.contentHash) {
				throw hashMismatch(ref);
			}
			artefactId = existing.id;
		}
		await db.insert(approvalArtefact).values({ approvalId, artefactId }).onConflictDoNothing();
	}
}

/**
 * Records what a worker committed for one step run. A repeat of the same commit (a retry that
 * made no new commit, or a second visit with unchanged content) is the same artefact, so the row
 * moves to the latest step run, which is what `artefactsOfStepRun` reads. A different hash for
 * the same commit cannot be true, so it is refused.
 */
export async function recordArtefacts(
	db: Db,
	runId: string,
	stepRunId: string,
	refs: readonly ArtefactRef[],
) {
	for (const ref of refs) {
		const [row] = await db
			.insert(artefact)
			.values({ ...ref, ref: ref.ref ?? null, runId, stepRunId })
			.onConflictDoUpdate({
				target: [artefact.repo, artefact.path, artefact.commitSha],
				set: { runId, stepRunId },
				setWhere: eq(artefact.contentHash, ref.contentHash),
			})
			.returning({ id: artefact.id });
		if (!row) {
			throw hashMismatch(ref);
		}
	}
}
