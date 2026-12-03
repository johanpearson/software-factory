/** Subscription cost is notional (10 §3), so the page always says so next to the figure. */
export const money = (usd: number): string => `$${usd.toFixed(usd < 1 ? 4 : 2)}`;

export const tokens = (n: number): string => {
	if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
	if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
	return String(n);
};
