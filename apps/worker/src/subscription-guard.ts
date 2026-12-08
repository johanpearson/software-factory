// The claude-code/subscription runtime must bill the operator's Pro plan, never an API
// (ADR 0001). Claude Code switches to API or cloud-provider billing when any of these
// variables is present, and some SDK versions treat a set-but-empty key as present.
const FORBIDDEN_PREFIXES = ["ANTHROPIC_", "CLAUDE_CODE_USE_"] as const;

export function findBillingOverrides(env: NodeJS.ProcessEnv): string[] {
	return Object.keys(env)
		.filter((name) => FORBIDDEN_PREFIXES.some((prefix) => name.startsWith(prefix)))
		.sort();
}

export function assertSubscriptionEnvironment(env: NodeJS.ProcessEnv): void {
	const found = findBillingOverrides(env);
	if (found.length > 0) {
		throw new Error(
			`Refusing to run subscription jobs: ${found.join(", ")} would switch Claude Code to metered billing. Unset them in the worker environment.`,
		);
	}
}
