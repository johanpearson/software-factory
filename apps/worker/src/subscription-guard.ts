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

// Agent sessions get an allow-listed environment, never the worker's own, so secrets the
// worker holds (API tokens, worker credentials) cannot leak into a session.
const SESSION_ENV_ALLOWLIST = ["PATH", "HOME", "USER", "SHELL", "LANG", "TERM", "TMPDIR"] as const;

export function buildSessionEnv(env: NodeJS.ProcessEnv): Record<string, string> {
	const sessionEnv: Record<string, string> = {};
	for (const name of SESSION_ENV_ALLOWLIST) {
		const value = env[name];
		if (value !== undefined) sessionEnv[name] = value;
	}
	return sessionEnv;
}
