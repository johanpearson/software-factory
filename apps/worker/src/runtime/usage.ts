import type { SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import { UsageReport } from "@factory/contracts";

export const SUBSCRIPTION_PROFILE = "claude-code/subscription";

/**
 * Maps the SDK's result message to a usage report. Cost is notional: the SDK prices the tokens
 * at list rates even though the Pro plan bills nothing per session.
 */
export function usageFromResult(result: SDKResultMessage, role?: string): UsageReport {
	const success = result.subtype === "success" && !result.is_error;
	return UsageReport.parse({
		billingType: "subscription",
		provider: "anthropic",
		runtimeProfile: SUBSCRIPTION_PROFILE,
		role,
		model: Object.keys(result.modelUsage)[0],
		inputTokens: result.usage.input_tokens ?? 0,
		outputTokens: result.usage.output_tokens ?? 0,
		cacheReadTokens: result.usage.cache_read_input_tokens ?? 0,
		cacheWriteTokens: result.usage.cache_creation_input_tokens ?? 0,
		estimatedCostUsd: result.total_cost_usd,
		durationMs: Math.round(result.duration_ms),
		success,
		error: success ? undefined : errorText(result),
	});
}

export function errorText(result: SDKResultMessage): string {
	if (result.subtype === "success") return result.result || "session ended with an error";
	return result.errors.join("; ") || result.subtype;
}
