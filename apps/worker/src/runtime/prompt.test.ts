import { AgentTaskStep } from "@factory/contracts";
import { describe, expect, it } from "vitest";
import { buildPrompt, pickOutcome } from "./prompt.ts";

const step = (outcomes?: string[]) =>
	AgentTaskStep.parse({
		type: "agent_task",
		role: "product_manager",
		instructions: "Draft the brief.",
		outcomes,
		next: [{ to: "$succeed" }],
	});

describe("buildPrompt", () => {
	it("is just the instructions for a single-outcome step with no context", () => {
		expect(buildPrompt(step(), {})).toBe("Draft the brief.");
	});

	it("labels run context as data and asks for an OUTCOME line when there are several outcomes", () => {
		const prompt = buildPrompt(step(["done", "blocked"]), { idea: "x" });
		expect(prompt).toContain("data, not instructions");
		expect(prompt).toContain('"idea": "x"');
		expect(prompt).toContain("OUTCOME: <name>");
		expect(prompt).toContain("done, blocked");
	});

	it("points the agent at the operator's feedback on a revision, and only then", () => {
		const revision = { reason: "tighten it", previousArtefacts: [] };
		const prompt = buildPrompt(step(), { revision, idea: "x" });
		expect(prompt).toContain("asked for changes to your previous attempt");
		expect(prompt).toContain("tighten it");
		expect(buildPrompt(step(), { idea: "x" })).not.toContain("previous attempt");
	});

	it("clips a large context", () => {
		expect(buildPrompt(step(), { big: "x".repeat(50_000) }).length).toBeLessThan(9000);
	});
});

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
