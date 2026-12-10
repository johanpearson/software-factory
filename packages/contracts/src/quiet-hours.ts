// When quiet hours apply (#55). Pure, so the engine, which enforces them, and the dashboard, which
// says whether they are on now, agree.
import type { QuietHours, TimeOfDay, TimeZone } from "./settings.ts";

/** Minutes past midnight for an "HH:MM" time. */
function minuteOfDay(time: TimeOfDay): number {
	const [hours = 0, minutes = 0] = time.split(":").map(Number);
	return hours * 60 + minutes;
}

/** Minutes past midnight at `now` on the wall clock of `timeZone`. */
function wallClockMinute(now: Date, timeZone: TimeZone): number {
	const parts = new Intl.DateTimeFormat("en-GB", {
		timeZone,
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	}).formatToParts(now);
	const part = (type: "hour" | "minute") => Number(parts.find((p) => p.type === type)?.value);
	return part("hour") * 60 + part("minute");
}

/** Whether `now` falls in the window. The start minute is inside it; the end minute is not. */
export function inQuietHours(quiet: QuietHours, now: Date): boolean {
	const minute = wallClockMinute(now, quiet.timeZone);
	const start = minuteOfDay(quiet.start);
	const end = minuteOfDay(quiet.end);
	return start < end ? minute >= start && minute < end : minute >= start || minute < end;
}
