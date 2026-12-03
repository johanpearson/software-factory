import { describe, expect, it } from "vitest";
import { assertInitTools, ToolPolicyError } from "./init-tools.ts";
import { TOOL_PROFILES } from "./tool-profiles.ts";

describe("assertInitTools", () => {
	const review = TOOL_PROFILES.review;

	it("accepts exactly the profile's tools", () => {
		expect(assertInitTools([...review.tools], review)).toEqual({ missing: [] });
	});

	it("reports tools the session lacks without failing", () => {
		expect(assertInitTools(["Read"], review).missing).toEqual(["Glob", "Grep", "Bash"]);
	});

	it("fails when the session has a tool the profile does not grant", () => {
		expect(() => assertInitTools(["Read", "Agent", "WebFetch"], review)).toThrow(ToolPolicyError);
		expect(() => assertInitTools(["Read", "Agent"], review)).toThrow(/Agent/);
	});
});
