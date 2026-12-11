import type { SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import type { RuntimeProfileId, UsageMeter } from "@factory/ai-gateway";
import { UsageReport } from "@factory/contracts";

export const SUBSCRIPTION_PROFILE: RuntimeProfileId = "claude-code/subscription";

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
		model: dominantModel(result.modelUsage),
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

/**
 * A session can use several models: the SDK runs helper work, such as summarising a fetched page,
 * on a small one. Real sessions showed the helper reads the most tokens while the role's model
 * writes the document, so token counts pick the wrong one. Record the model that cost the most:
 * the larger model's price per token outweighs the helper's volume. Tokens break a tie.
 */
export function dominantModel(modelUsage: SDKResultMessage["modelUsage"]): string | undefined {
	let best: { model: string; cost: number; tokens: number } | undefined;
	for (const [model, u] of Object.entries(modelUsage)) {
		const tokens =
			u.inputTokens + u.outputTokens + u.cacheReadInputTokens + u.cacheCreationInputTokens;
		const candidate = { model, cost: u.costUSD, tokens };
		if (!best || outranks(candidate, best)) best = candidate;
	}
	return best?.model;
}

/** Higher cost wins; equal cost goes to the model that read and wrote more tokens. */
function outranks(a: { cost: number; tokens: number }, b: { cost: number; tokens: number }) {
	return a.cost === b.cost ? a.tokens > b.tokens : a.cost > b.cost;
}

/** The subscription adapter's UsageMeter: the SDK's result message becomes the usage record. */
export const subscriptionMeter: UsageMeter<SDKResultMessage> = {
	measure: (result, { role, runtimeProfile = SUBSCRIPTION_PROFILE }) => ({
		...usageFromResult(result, role),
		runtimeProfile,
	}),
};

export function errorText(result: SDKResultMessage): string {
	if (result.subtype === "success") return result.result || "session ended with an error";
	return result.errors.join("; ") || result.subtype;
}
