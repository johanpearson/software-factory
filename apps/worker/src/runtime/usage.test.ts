import type { SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it } from "vitest";
import { usageFromResult } from "./usage.ts";

const tokens = (inputTokens: number, outputTokens: number) => ({
	inputTokens,
	outputTokens,
	cacheReadInputTokens: 0,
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

describe("usageFromResult model", () => {
	it("records the model that handled the most tokens, not the first key", () => {
		const report = usageFromResult(
			result({ "claude-haiku-5-5": tokens(50, 10), "claude-sonnet-5-5": tokens(4000, 900) }),
		);
		expect(report.model).toBe("claude-sonnet-5-5");
	});

	it("counts cache tokens, since a long session mostly reads cache", () => {
		const report = usageFromResult(
			result({
				"claude-haiku-5-5": tokens(500, 100),
				"claude-sonnet-5-5": { ...tokens(5, 5), cacheReadInputTokens: 20000 },
			}),
		);
		expect(report.model).toBe("claude-sonnet-5-5");
	});

	it("handles a single model and an empty record", () => {
		expect(usageFromResult(result({ "claude-sonnet-5-5": tokens(1, 1) })).model).toBe(
			"claude-sonnet-5-5",
		);
		expect(usageFromResult(result({})).model).toBeUndefined();
	});
});
