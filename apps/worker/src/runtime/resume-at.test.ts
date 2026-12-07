import { JobResult } from "@factory/contracts";
import { describe, expect, it } from "vitest";
import { toResumeAt } from "./resume-at.ts";

describe("toResumeAt", () => {
	it("passes a normal reset time through as an ISO string", () => {
		expect(toResumeAt(new Date(1_800_000_000_000))).toBe("2027-01-15T08:00:00.000Z");
	});

	it("sends nothing when there is no reset time, so the engine waits its default", () => {
		expect(toResumeAt(undefined)).toBeUndefined();
	});

	// The SDK reports seconds; a bad value becomes an invalid Date, and toISOString would throw.
	it("sends nothing for an invalid date instead of throwing", () => {
		expect(toResumeAt(new Date(Number.NaN))).toBeUndefined();
	});

	it.each([
		["far beyond year 9999", new Date(1e12 * 1000)],
		["the largest date", new Date(8.64e15)],
	])("keeps a date %s inside what the API accepts", (_name, date) => {
		const out = toResumeAt(date);
		expect(out).toBeDefined();
		// The engine clamps the wait to 7 days; the worker only has to send a time the API parses.
		expect(JobResult.safeParse({ status: "paused", reason: "x", resumeAt: out }).success).toBe(
			true,
		);
	});

	it("keeps a time in the past, which the engine raises to its minimum wait", () => {
		const out = toResumeAt(new Date(0));
		expect(JobResult.safeParse({ status: "paused", reason: "x", resumeAt: out }).success).toBe(
			true,
		);
	});
});
