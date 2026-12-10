import { describe, expect, it } from "vitest";
import { inQuietHours } from "../src/quiet-hours.ts";
import { QuietHours, WorkerSettings } from "../src/settings.ts";

const DAYTIME = { start: "09:00", end: "17:00", timeZone: "UTC" };
const OVERNIGHT = { start: "22:00", end: "07:00", timeZone: "UTC" };
const NINE_UTC = { start: "09:00", end: "10:00", timeZone: "UTC" };
const NINE_STOCKHOLM = { ...NINE_UTC, timeZone: "Europe/Stockholm" };

describe("inQuietHours", () => {
	// The start minute is inside the window and the end minute is not. 08:30 UTC is 09:30 in
	// Stockholm in winter.
	it.each([
		{ window: DAYTIME, now: "2026-12-10T08:59:00Z", quiet: false },
		{ window: DAYTIME, now: "2026-12-10T09:00:00Z", quiet: true },
		{ window: DAYTIME, now: "2026-12-10T16:59:00Z", quiet: true },
		{ window: DAYTIME, now: "2026-12-10T17:00:00Z", quiet: false },
		{ window: OVERNIGHT, now: "2026-12-10T21:59:00Z", quiet: false },
		{ window: OVERNIGHT, now: "2026-12-10T23:30:00Z", quiet: true },
		{ window: OVERNIGHT, now: "2026-12-11T06:59:00Z", quiet: true },
		{ window: OVERNIGHT, now: "2026-12-11T07:00:00Z", quiet: false },
		{ window: NINE_STOCKHOLM, now: "2026-12-10T08:30:00Z", quiet: true },
		{ window: NINE_UTC, now: "2026-12-10T08:30:00Z", quiet: false },
	])("$window.start-$window.end $window.timeZone at $now: $quiet", (row) => {
		expect(inQuietHours(QuietHours.parse(row.window), new Date(row.now))).toBe(row.quiet);
	});
});

describe("WorkerSettings", () => {
	it.each([
		{ name: "concurrency 2, no quiet hours", concurrency: 2, quietHours: null, ok: true },
		{ name: "concurrency 0", concurrency: 0, quietHours: null, ok: false },
		{ name: "concurrency 3", concurrency: 3, quietHours: null, ok: false },
		{ name: "hour 24", concurrency: 1, quietHours: { ...OVERNIGHT, start: "24:00" }, ok: false },
		{
			name: "a one-digit hour",
			concurrency: 1,
			quietHours: { ...OVERNIGHT, end: "7:00" },
			ok: false,
		},
		{
			name: "an unknown zone",
			concurrency: 1,
			quietHours: { ...OVERNIGHT, timeZone: "Mars/Olympus" },
			ok: false,
		},
		{
			name: "an empty window",
			concurrency: 1,
			quietHours: { ...OVERNIGHT, end: "22:00" },
			ok: false,
		},
		{
			name: "a real zone",
			concurrency: 1,
			quietHours: { ...OVERNIGHT, timeZone: "Europe/Stockholm" },
			ok: true,
		},
	])("$name: accepted is $ok", ({ name: _name, ok, ...input }) => {
		expect(WorkerSettings.safeParse(input).success).toBe(ok);
	});
});
