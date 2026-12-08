/** Subscription cost is notional (10 §3), so the page always says so next to the figure. */
export const money = (usd: number): string => `$${usd.toFixed(usd < 1 ? 4 : 2)}`;
