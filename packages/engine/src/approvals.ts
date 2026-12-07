// Approval persistence helpers. The engine owns the transactions (it must hold the run lock
// while an approval decision resumes the run), so these take an open `Db` and never start one.
import { createHash } from "node:crypto";
import type { ApprovalView, ArtefactRef, BoundArtefact } from "@factory/contracts";
import { approval, approvalArtefact, artefact, type schema, stepRun } from "@factory/db";
import { and, desc, eq, type SQL } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";

type Db = NodePgDatabase<typeof schema>;

/**
 * Looks up what a bound artefact is *now*. Content lives in git (ADR 0007), so the engine
 * cannot read it; the host supplies this. Returns null when the path no longer exists.
 */
export interface ArtefactResolver {
	current(ref: {
		repo: string;
		path: string;
		/** The branch the document was pushed to; absent means the default branch. */
		ref?: string;
	}): Promise<{ commitSha: string; contentHash: string } | null>;
}

/**
 * Reads a bound artefact's bytes at exactly its recorded commit. Like the resolver, the host
 * supplies it, because content lives in git (ADR 0007).
 */
export interface ArtefactReader {
	read(ref: { repo: string; path: string; commitSha: string }): Promise<Uint8Array | null>;
}

/** `sha256:` and the hex digest of the file's bytes: the form every artefact record uses. */
export const contentHashOf = (bytes: Uint8Array): string =>
	`sha256:${createHash("sha256").update(bytes).digest("hex")}`;

/** The actor may not perform this action, whatever the input. */
export class ForbiddenError extends Error {
	override name = "ForbiddenError";
}

/** The approval is bound to artefacts but the content cannot be checked, so it cannot be decided. */
export class ArtefactVerificationError extends Error {
	override name = "ArtefactVerificationError";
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
				throw new ArtefactVerificationError(
					`${ref.repo}:${ref.path}@${ref.commitSha} is already recorded with a different content hash`,
				);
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
			throw new ArtefactVerificationError(
				`${ref.repo}:${ref.path}@${ref.commitSha} is already recorded with a different content hash`,
			);
		}
	}
}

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

// Only a pull request on github.com may reach the card, which renders it as a link. The worker
// writes the URL, but the output is free-form JSON, so the shape is checked here.
const PULL_REQUEST_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/;

/** What the step run that produced an approval's artefacts reported, as the card shows it. */
async function producerReportOf(
	db: Db,
	approvalId: string,
): Promise<{ agentMessage: string | null; pullRequestUrl: string | null }> {
	const [row] = await db
		.select({ output: stepRun.output })
		.from(approvalArtefact)
		.innerJoin(artefact, eq(artefact.id, approvalArtefact.artefactId))
		.innerJoin(stepRun, eq(stepRun.id, artefact.stepRunId))
		.where(eq(approvalArtefact.approvalId, approvalId))
		.limit(1);
	const output = (row?.output ?? {}) as { result?: unknown; pullRequestUrl?: unknown };
	return {
		agentMessage: typeof output.result === "string" && output.result !== "" ? output.result : null,
		pullRequestUrl:
			typeof output.pullRequestUrl === "string" && PULL_REQUEST_URL.test(output.pullRequestUrl)
				? output.pullRequestUrl
				: null,
	};
}

export async function loadApprovals(db: Db, where?: SQL): Promise<ApprovalView[]> {
	const rows = await db
		.select()
		.from(approval)
		.where(where)
		.orderBy(desc(approval.requestedAt), desc(approval.id));
	return Promise.all(
		rows.map(async (row) => ({
			id: row.id,
			kind: row.kind as ApprovalView["kind"],
			status: row.status,
			risk: row.risk as ApprovalView["risk"],
			requestedAction: row.requestedAction,
			reason: row.reason,
			diffSummary: row.diffSummary,
			riskNotes: row.riskNotes as string[],
			runId: row.runId,
			stepRunId: row.stepRunId,
			decisionReason: row.decisionReason,
			approver: row.approver,
			requestedAt: row.requestedAt.toISOString(),
			decidedAt: row.decidedAt?.toISOString() ?? null,
			expiresAt: row.expiresAt?.toISOString() ?? null,
			artefacts: await boundArtefacts(db, row.id),
			...(await producerReportOf(db, row.id)),
		})),
	);
}
