// Worker identity: enrolment codes, tokens and the worker list (issue #10, 06 security model).
//
// Codes and tokens are 256-bit random values, so a plain SHA-256 is enough to store them: there
// is nothing to brute-force, unlike a password. The raw value is shown once and never stored.
import { createHash, randomBytes } from "node:crypto";
import type { WorkerCapabilities, WorkerView } from "@factory/contracts";
import { WORKER_TOKEN_PREFIX } from "@factory/contracts";
import { type schema, worker, workerEnrolment } from "@factory/db";
import { and, eq, gt, isNull } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";

type Db = NodePgDatabase<typeof schema>;

const ENROLMENT_CODE_PREFIX = "fwe_";
export const DEFAULT_ENROLMENT_TTL_SECONDS = 15 * 60;

/** The code is unknown, used, or expired. One error for all three, so a caller learns nothing. */
export class InvalidEnrolmentError extends Error {
	override name = "InvalidEnrolmentError";
}

export const hashSecret = (secret: string) => createHash("sha256").update(secret).digest("hex");
const newSecret = (prefix: string) => `${prefix}${randomBytes(32).toString("base64url")}`;

export async function insertEnrolmentCode(
	db: Db,
	now: Date,
	ttlSeconds: number,
): Promise<{ code: string; expiresAt: Date }> {
	const code = newSecret(ENROLMENT_CODE_PREFIX);
	const expiresAt = new Date(now.getTime() + ttlSeconds * 1000);
	await db.insert(workerEnrolment).values({ codeHash: hashSecret(code), expiresAt });
	return { code, expiresAt };
}

/** Spends the code and creates the worker. Throws {@link InvalidEnrolmentError} if it cannot. */
export async function enrol(
	db: Db,
	now: Date,
	input: { code: string; name: string; capabilities: WorkerCapabilities },
): Promise<{ workerId: string; token: string }> {
	const [code] = await db
		.select({ id: workerEnrolment.id })
		.from(workerEnrolment)
		.where(
			and(
				eq(workerEnrolment.codeHash, hashSecret(input.code)),
				isNull(workerEnrolment.usedAt),
				gt(workerEnrolment.expiresAt, now),
			),
		)
		// Two workers racing on one code: the second waits, then finds it used.
		.for("update");
	if (!code) throw new InvalidEnrolmentError("enrolment code is invalid, used or expired");

	const token = newSecret(WORKER_TOKEN_PREFIX);
	const [created] = await db
		.insert(worker)
		.values({
			name: input.name,
			tokenHash: hashSecret(token),
			capabilities: input.capabilities,
			enrolledAt: now,
		})
		.returning({ id: worker.id });
	if (!created) throw new Error("worker insert returned nothing");
	await db
		.update(workerEnrolment)
		.set({ usedAt: now, workerId: created.id })
		.where(eq(workerEnrolment.id, code.id));
	return { workerId: created.id, token };
}

/** The worker a token belongs to, or null for an unknown or revoked token. */
export async function workerForToken(db: Db, token: string): Promise<{ id: string } | null> {
	const [row] = await db
		.select({ id: worker.id })
		.from(worker)
		.where(and(eq(worker.tokenHash, hashSecret(token)), isNull(worker.revokedAt)));
	return row ?? null;
}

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
