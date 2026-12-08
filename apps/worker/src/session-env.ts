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
