import { z } from "zod";

/**
 * How many jobs may hold a lease at once, across all workers. Background sessions share the
 * operator's Pro limits with interactive work, so the cost model caps it at 2 (10 §4).
 */
export const MAX_WORKER_CONCURRENCY = 2;

/** A wall-clock time of day, "HH:MM" in 24-hour form. */
export const TimeOfDay = z
	.string()
	.regex(/^([01]\d|2[0-3]):[0-5]\d$/, "expected HH:MM in 24-hour form")
	.brand<"TimeOfDay">();
export type TimeOfDay = z.infer<typeof TimeOfDay>;

function isTimeZone(name: string): boolean {
	try {
		new Intl.DateTimeFormat("en", { timeZone: name });
		return true;
	} catch {
		return false;
	}
}

/** An IANA time zone name the runtime knows, such as "Europe/Stockholm". */
export const TimeZone = z
	.string()
	.min(1)
	.refine(isTimeZone, "unknown time zone")
	.brand<"TimeZone">();
export type TimeZone = z.infer<typeof TimeZone>;

/**
 * A daily window in which no job starts. `end` may be earlier than `start`: the window then runs
 * past midnight. Jobs already running finish.
 */
export const QuietHours = z
	.object({ start: TimeOfDay, end: TimeOfDay, timeZone: TimeZone })
	.refine((q) => q.start !== q.end, { message: "start and end must differ", path: ["end"] });
export type QuietHours = z.infer<typeof QuietHours>;

export const WorkerSettings = z.object({
	concurrency: z.int().min(1).max(MAX_WORKER_CONCURRENCY),
	quietHours: QuietHours.nullable(),
});
export type WorkerSettings = z.infer<typeof WorkerSettings>;
