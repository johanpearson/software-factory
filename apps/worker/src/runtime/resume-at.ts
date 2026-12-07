// The reset time of a usage limit comes from the SDK as seconds since 1970, so a bad value turns
// into an invalid or absurd Date. The API only accepts four-digit-year ISO times, and the engine
// clamps the wait itself (1 minute to 7 days), so the worker's job is only to send something
// valid, or nothing, instead of throwing and spending a retry on what is a pause.
const LATEST = new Date("9999-12-31T23:59:59.000Z");

export function toResumeAt(resetsAt: Date | undefined): string | undefined {
	if (!resetsAt || Number.isNaN(resetsAt.getTime())) return undefined;
	return (resetsAt > LATEST ? LATEST : resetsAt).toISOString();
}
