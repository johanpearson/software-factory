// A worker's usage report as the engine receives it; tests override the fields they care about.
export const usageReport = (over: Record<string, unknown> = {}) => ({
	billingType: "subscription" as const,
	provider: "anthropic",
	runtimeProfile: "claude-code/subscription",
	role: "product_manager",
	model: "claude-haiku",
	inputTokens: 5,
	outputTokens: 7,
	cacheReadTokens: 2,
	cacheWriteTokens: 1,
	estimatedCostUsd: 0.015,
	durationMs: 900,
	success: true,
	...over,
});
