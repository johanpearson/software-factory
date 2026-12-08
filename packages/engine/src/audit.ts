import { auditEvent } from "@factory/db";
import type { Actor, Db } from "./context.ts";

export interface AuditEntry {
	action: string;
	subjectType: string;
	subjectId: string;
	data: object;
}

/** Every mutating command writes one of these in the same transaction as its change. */
export function audit(db: Db, actor: Actor, entry: AuditEntry) {
	return db.insert(auditEvent).values({ actorType: actor.type, actorId: actor.id, ...entry });
}
