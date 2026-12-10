import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { WorkerEvent } from "@factory/contracts";
import { describe, expect, it } from "vitest";
import { ToolPolicyError } from "../init-tools.ts";
import { TOOL_PROFILES } from "../tool-profiles.ts";
import { runSession } from "./run-session.ts";

// Messages are cast: the SDK's types carry dozens of fields the runner never reads.
const msg = (m: unknown) => m as SDKMessage;
async function* stream(...messages: unknown[]) {
	for (const m of messages) yield msg(m);
}

const init = (tools: string[]) => ({
	type: "system",
	subtype: "init",
	tools,
	model: "claude-sonnet-5-5",
});
const usage = {
	input_tokens: 10,
	output_tokens: 5,
	cache_read_input_tokens: 2,
	cache_creation_input_tokens: 1,
};
const success = {
	type: "result",
	subtype: "success",
	is_error: false,
	result: "done",
	duration_ms: 1200.4,
	total_cost_usd: 0.015,
	usage,
	modelUsage: {
		"claude-haiku": {
			costUSD: 0.015,
			inputTokens: 10,
			outputTokens: 5,
			cacheReadInputTokens: 2,
			cacheCreationInputTokens: 1,
		},
	},
};

function collect() {
	const events: WorkerEvent[] = [];
	return { events, emit: (e: WorkerEvent) => void events.push(e) };
}
const review = TOOL_PROFILES.review;

describe("runSession", () => {
	it("completes and reports subscription usage with a notional cost only", async () => {
		const { events, emit } = collect();
		const outcome = await runSession({
			stream: stream(
				init([...review.tools]),
				{
					type: "assistant",
					message: {
						content: [
							{ type: "text", text: "looking" },
							{ type: "tool_use", name: "Read", input: { file_path: "a.ts" } },
						],
					},
				},
				success,
			),
			profile: review,
			role: "security-engineer",
			emit,
		});
		expect(outcome.kind).toBe("completed");
		expect(outcome.usage).toMatchObject({
			billingType: "subscription",
			runtimeProfile: "claude-code/subscription",
			role: "security-engineer",
			model: "claude-haiku",
			inputTokens: 10,
			cacheWriteTokens: 1,
			estimatedCostUsd: 0.015,
			durationMs: 1200,
			success: true,
		});
		expect(events.map((e) => e.kind)).toEqual([
			"note",
			"agent_message",
			"tool_call",
			"note",
			"usage",
		]);
		// What the session was started on and what the SDK says it used, side by side (#108).
		expect(events[3]).toMatchObject({
			kind: "note",
			data: {
				event: "session_models",
				initModel: "claude-sonnet-5-5",
				recordedModel: "claude-haiku",
				modelUsage: { "claude-haiku": { inputTokens: 10 } },
			},
		});
	});

	it("stops with a policy error when init lists a tool outside the profile", async () => {
		const { events, emit } = collect();
		await expect(
			runSession({
				stream: stream(init(["Read", "Agent"]), success),
				profile: review,
				emit,
			}),
		).rejects.toBeInstanceOf(ToolPolicyError);
		expect(events).toEqual([]);
	});

	it("treats a rejected rate limit followed by an error result as a usage limit, not a failure", async () => {
		const { emit } = collect();
		const outcome = await runSession({
			stream: stream(
				init([...review.tools]),
				{
					type: "rate_limit_event",
					rate_limit_info: { status: "rejected", resetsAt: 1_800_000_000 },
				},
				{ ...success, subtype: "error_during_execution", is_error: true, errors: ["limit"] },
			),
			profile: review,
			emit,
		});
		expect(outcome).toMatchObject({ kind: "usage_limit", resetsAt: new Date(1_800_000_000_000) });
	});

	it("reports other errors as failed", async () => {
		const { emit } = collect();
		const outcome = await runSession({
			stream: stream(init([...review.tools]), {
				...success,
				subtype: "error_max_turns",
				is_error: true,
				errors: [],
			}),
			profile: review,
			emit,
		});
		expect(outcome).toMatchObject({ kind: "failed", error: "error_max_turns" });
		expect(outcome.usage.success).toBe(false);
	});

	it("fails if the stream ends without a result", async () => {
		await expect(
			runSession({ stream: stream(init([...review.tools])), profile: review, emit: () => {} }),
		).rejects.toThrow(/without a result/);
	});
});
