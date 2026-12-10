// The operator's worker settings: how many jobs may run at once and when none may start (#55).
import { inQuietHours, QuietHours, type WorkerSettings } from "@factory/contracts";
import { jobLease, workerSettings } from "@factory/db";
import { count, isNull } from "drizzle-orm";
import { audit } from "./audit.ts";
import type { Actor, Db, EngineContext, Tx } from "./context.ts";
import { requireOperator } from "./permissions.ts";

type SettingsRow = typeof workerSettings.$inferSelect;

/**
 * The quiet-hours columns were written from a parsed QuietHours, and a check constraint keeps them
 * all set or all null, so parsing them again holds.
 */
function toSettings(row: SettingsRow): WorkerSettings {
	const { quietStart, quietEnd, quietTimeZone } = row;
	return {
		concurrency: row.concurrency,
		quietHours:
			quietStart === null
				? null
				: QuietHours.parse({ start: quietStart, end: quietEnd, timeZone: quietTimeZone }),
	};
}

/** The migration seeds the row; a missing one is a broken install, not a default. */
function seeded(row: SettingsRow | undefined): SettingsRow {
	if (!row) throw new Error("worker_settings has no row; run `pnpm db:migrate`");
	return row;
}

export async function loadWorkerSettings(db: Db): Promise<WorkerSettings> {
	const [row] = await db.select().from(workerSettings);
	return toSettings(seeded(row));
}

export async function saveWorkerSettings(
	ctx: EngineContext,
	tx: Tx,
	settings: WorkerSettings,
	actor: Actor,
): Promise<WorkerSettings> {
	requireOperator(actor, "change worker settings");
	const { quietHours } = settings;
	const [row] = await tx.db
		.update(workerSettings)
		.set({
			concurrency: settings.concurrency,
			quietStart: quietHours?.start ?? null,
			quietEnd: quietHours?.end ?? null,
			quietTimeZone: quietHours?.timeZone ?? null,
			updatedAt: ctx.now(),
		})
		.returning();
	await audit(tx.db, actor, {
		action: "worker_settings.updated",
		subjectType: "worker_settings",
		subjectId: "worker_settings",
		data: settings,
	});
	return toSettings(seeded(row));
}

/**
 * Whether a job may start now: outside quiet hours and below the concurrency limit. It locks the
 * settings row until the transaction ends, so two lease requests cannot both see a free slot.
 */
export async function leaseAllowed(ctx: EngineContext, tx: Tx): Promise<boolean> {
	const [row] = await tx.db.select().from(workerSettings).for("update");
	const settings = toSettings(seeded(row));
	if (settings.quietHours && inQuietHours(settings.quietHours, ctx.now())) return false;
	const [live] = await tx.db.select({ n: count() }).from(jobLease).where(isNull(jobLease.endedAt));
	return (live?.n ?? 0) < settings.concurrency;
}
