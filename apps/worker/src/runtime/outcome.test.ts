import { describe, expect, it } from "vitest";
import { pickOutcome } from "./outcome.ts";

describe("pickOutcome", () => {
	it("needs no signal from the agent for a single outcome", () => {
		expect(pickOutcome(["done"], "anything")).toBe("done");
	});

	it("takes the last OUTCOME line", () => {
		expect(pickOutcome(["done", "blocked"], "OUTCOME: done\nmore\nOUTCOME: blocked")).toBe(
			"blocked",
		);
	});

	it("rejects a missing or unknown outcome", () => {
		expect(pickOutcome(["done", "blocked"], "all good")).toBeUndefined();
		expect(pickOutcome(["done", "blocked"], "OUTCOME: maybe")).toBeUndefined();
	});
});
