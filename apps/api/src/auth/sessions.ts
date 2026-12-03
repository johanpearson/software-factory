import { createHash, randomBytes } from "node:crypto";
import { type Db, operatorSession } from "@factory/db";
import { and, eq, gt, isNull } from "drizzle-orm";

/** Anything that can run queries: the pool-backed handle or a transaction on it. */
export type Queryable = Pick<Db, "select" | "insert" | "update">;

export interface SessionPolicy {
	/** Hard limit from login, however active. */
	absoluteMs: number;
	/** Limit since the last request. */
	idleMs: number;
}

export const DEFAULT_SESSION_POLICY: SessionPolicy = {
	absoluteMs: 12 * 3_600_000,
	idleMs: 2 * 3_600_000,
};

export interface ActiveSession {
	id: string;
	csrfToken: string;
	expiresAt: Date;
}

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
// Writing last_seen on every request would turn each GET into a write.
const TOUCH_INTERVAL_MS = 60_000;

export class SessionStore {
	readonly #policy: SessionPolicy;
	readonly #now: () => Date;

	constructor(options: { policy?: SessionPolicy; now?: () => Date } = {}) {
		this.#policy = options.policy ?? DEFAULT_SESSION_POLICY;
		this.#now = options.now ?? (() => new Date());
	}

	/** The raw token exists only here and in the cookie; the database keeps its hash. */
	async create(db: Queryable): Promise<{ token: string; session: ActiveSession }> {
		const token = randomBytes(32).toString("base64url");
		const csrfToken = randomBytes(32).toString("base64url");
		const now = this.#now();
		const expiresAt = new Date(now.getTime() + this.#policy.absoluteMs);
		const [row] = await db
			.insert(operatorSession)
			.values({
				tokenHash: hashToken(token),
				csrfToken,
				createdAt: now,
				lastSeenAt: now,
				expiresAt,
			})
			.returning({ id: operatorSession.id });
		if (!row) throw new Error("session insert returned no row");
		return { token, session: { id: row.id, csrfToken, expiresAt } };
	}

	async resolve(db: Queryable, token: string): Promise<ActiveSession | null> {
		const now = this.#now();
		const idleCutoff = new Date(now.getTime() - this.#policy.idleMs);
		const [row] = await db
			.select()
			.from(operatorSession)
			.where(
				and(
					eq(operatorSession.tokenHash, hashToken(token)),
					isNull(operatorSession.revokedAt),
					gt(operatorSession.expiresAt, now),
					gt(operatorSession.lastSeenAt, idleCutoff),
				),
			);
		if (!row) return null;
		if (now.getTime() - row.lastSeenAt.getTime() > TOUCH_INTERVAL_MS) {
			await db
				.update(operatorSession)
				.set({ lastSeenAt: now })
				.where(eq(operatorSession.id, row.id));
		}
		return { id: row.id, csrfToken: row.csrfToken, expiresAt: row.expiresAt };
	}

	async revoke(db: Queryable, sessionId: string): Promise<void> {
		await db
			.update(operatorSession)
			.set({ revokedAt: this.#now() })
			.where(and(eq(operatorSession.id, sessionId), isNull(operatorSession.revokedAt)));
	}
}
