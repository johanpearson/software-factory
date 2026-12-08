import { auditEvent, type DbHandle } from "@factory/db";
import type { Actor } from "@factory/engine";
import type { SessionStore } from "./sessions.ts";

export const ACTORS = {
	operator: { type: "operator", id: "operator" },
	// Failed logins have no authenticated actor; the system records them.
	system: { type: "system", id: "auth" },
} as const satisfies Record<string, Actor>;

/** The storage the audited login steps write to. */
export interface SessionStorage {
	handle: Pick<DbHandle, "db">;
	sessions: SessionStore;
}

/** The request being served, as far as an audit row needs it. */
export interface AuditedRequest {
	id: string;
}

export async function recordFailedLogin(
	{ handle }: SessionStorage,
	request: AuditedRequest,
): Promise<void> {
	await handle.db.insert(auditEvent).values({
		actorType: ACTORS.system.type,
		actorId: ACTORS.system.id,
		action: "operator.login_failed",
		requestId: request.id,
	});
}

/** A session and its audit row are created together or not at all. */
export function openSession({ handle, sessions }: SessionStorage, request: AuditedRequest) {
	return handle.db.transaction(async (tx) => {
		const created = await sessions.create(tx);
		await tx.insert(auditEvent).values({
			actorType: ACTORS.operator.type,
			actorId: ACTORS.operator.id,
			action: "operator.login",
			subjectType: "operator_session",
			subjectId: created.session.id,
			requestId: request.id,
		});
		return created;
	});
}

export async function closeSession(
	{ handle, sessions }: SessionStorage,
	end: { sessionId: string; request: AuditedRequest },
): Promise<void> {
	await handle.db.transaction(async (tx) => {
		await sessions.revoke(tx, end.sessionId);
		await tx.insert(auditEvent).values({
			actorType: ACTORS.operator.type,
			actorId: ACTORS.operator.id,
			action: "operator.logout",
			subjectType: "operator_session",
			subjectId: end.sessionId,
			requestId: end.request.id,
		});
	});
}
