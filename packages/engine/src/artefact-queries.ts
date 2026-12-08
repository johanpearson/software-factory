import type { ArtefactRef, BoundArtefact } from "@factory/contracts";
import { approvalArtefact, artefact, type schema } from "@factory/db";
import { eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";

type Db = NodePgDatabase<typeof schema>;

// The column is null for the default branch; the contract leaves the field out instead.
const withRef = <T extends { ref: string | null }>({ ref, ...rest }: T) =>
	ref === null ? rest : { ...rest, ref };

export async function artefactsOfStepRun(db: Db, stepRunId: string): Promise<ArtefactRef[]> {
	const rows = await db
		.select({
			type: artefact.type,
			repo: artefact.repo,
			path: artefact.path,
			commitSha: artefact.commitSha,
			contentHash: artefact.contentHash,
			ref: artefact.ref,
		})
		.from(artefact)
		.where(eq(artefact.stepRunId, stepRunId))
		.orderBy(artefact.repo, artefact.path);
	return rows.map(withRef);
}

export async function boundArtefacts(db: Db, approvalId: string): Promise<BoundArtefact[]> {
	const rows = await db
		.select({
			id: artefact.id,
			type: artefact.type,
			repo: artefact.repo,
			path: artefact.path,
			commitSha: artefact.commitSha,
			contentHash: artefact.contentHash,
			ref: artefact.ref,
		})
		.from(approvalArtefact)
		.innerJoin(artefact, eq(artefact.id, approvalArtefact.artefactId))
		.where(eq(approvalArtefact.approvalId, approvalId))
		.orderBy(artefact.repo, artefact.path);
	return rows.map(withRef);
}
