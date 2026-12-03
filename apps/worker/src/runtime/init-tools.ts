import type { ToolProfile } from "./tool-profiles.ts";

/** The session exposes a tool its profile does not grant. */
export class ToolPolicyError extends Error {
	override name = "ToolPolicyError";
}

/**
 * Checks the tool list the SDK reports at init against the profile. An extra tool is a policy
 * breach and fails the job; a missing one only narrows the session, so it is returned for
 * logging. The spike saw the count vary between identical sessions, hence the check.
 */
export function assertInitTools(
	reported: readonly string[],
	profile: ToolProfile,
): { missing: string[] } {
	const granted = new Set(profile.tools);
	const extra = reported.filter((t) => !granted.has(t));
	if (extra.length > 0) {
		throw new ToolPolicyError(
			`session exposes tools outside profile "${profile.name}": ${extra.join(", ")}`,
		);
	}
	return { missing: profile.tools.filter((t) => !reported.includes(t)) };
}
