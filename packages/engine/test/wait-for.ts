export async function waitFor<T>(
	probe: () => Promise<T | undefined | false>,
	{ timeoutMs = 15_000, intervalMs = 200 } = {},
): Promise<T> {
	const until = Date.now() + timeoutMs;
	for (;;) {
		const value = await probe();
		if (value) return value;
		if (Date.now() > until) throw new Error("condition not met in time");
		await new Promise((r) => setTimeout(r, intervalMs));
	}
}
