const OUTCOME_LINE = /^OUTCOME:\s*([a-z][a-z0-9_]*)\s*$/gim;

/**
 * The outcome the step reports. A single-outcome step needs no signal from the agent. For several,
 * the agent's last `OUTCOME:` line wins; anything else is undefined and the caller fails the job.
 */
export function pickOutcome(outcomes: readonly string[], finalText: string): string | undefined {
	if (outcomes.length === 1) return outcomes[0];
	const found = [...finalText.matchAll(OUTCOME_LINE)].at(-1)?.[1]?.toLowerCase();
	return found && outcomes.includes(found) ? found : undefined;
}
