import type { SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it } from "vitest";
import { usageFromResult } from "./usage.ts";

const used = (costUSD: number, inputTokens: number, outputTokens: number, cacheRead = 0) => ({
	costUSD,
	inputTokens,
	outputTokens,
	cacheReadInputTokens: cacheRead,
	cacheCreationInputTokens: 0,
});

function result(modelUsage: Record<string, unknown>) {
	return {
		type: "result",
		subtype: "success",
		is_error: false,
		result: "done",
		duration_ms: 10,
		total_cost_usd: 0,
		usage: {},
		modelUsage,
	} as unknown as SDKResultMessage;
}

const model = (modelUsage: Record<string, unknown>) => usageFromResult(result(modelUsage)).model;

describe("usageFromResult model", () => {
	// Numbers from a real research session (#108): the helper listed first and read twice the
	// tokens, but the role's model did the work and cost more.
	it("records the model that cost the most, not the first key or the most tokens", () => {
		expect(
			model({
				"claude-haiku-5-5": used(0.0472, 56763, 3071),
				"claude-sonnet-5-5": used(0.0868, 6, 3958, 28543),
			}),
		).toBe("claude-sonnet-5-5");
	});

	it("breaks a cost tie by tokens", () => {
		expect(model({ a: used(0, 5, 5), b: used(0, 500, 500) })).toBe("b");
	});

	it("handles a single model and an empty record", () => {
		expect(model({ "claude-sonnet-5-5": used(0.01, 1, 1) })).toBe("claude-sonnet-5-5");
		expect(model({})).toBeUndefined();
	});
});
