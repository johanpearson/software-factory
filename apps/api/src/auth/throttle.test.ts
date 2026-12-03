import { describe, expect, it } from "vitest";
import { LoginThrottle } from "./throttle.ts";

describe("LoginThrottle", () => {
	it("locks after max failures and reports the wait", () => {
		let now = 0;
		const throttle = new LoginThrottle({ maxFailures: 3, windowMs: 60_000, now: () => now });
		for (let i = 0; i < 2; i++) throttle.recordFailure();
		expect(throttle.retryAfterSeconds()).toBe(0);
		throttle.recordFailure();
		expect(throttle.retryAfterSeconds()).toBe(60);
		now = 30_000;
		expect(throttle.retryAfterSeconds()).toBe(30);
	});

	it("opens again once the failures age out, and on reset", () => {
		let now = 0;
		const throttle = new LoginThrottle({ maxFailures: 1, windowMs: 1000, now: () => now });
		throttle.recordFailure();
		expect(throttle.retryAfterSeconds()).toBeGreaterThan(0);
		now = 1001;
		expect(throttle.retryAfterSeconds()).toBe(0);
		throttle.recordFailure();
		throttle.reset();
		expect(throttle.retryAfterSeconds()).toBe(0);
	});
});
