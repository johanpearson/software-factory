/**
 * Locks login after repeated failures. There is one operator account, so the counter is global:
 * per-IP limits would add nothing on a localhost-only API and would not survive a move behind a
 * proxy. In memory on purpose: a restart is an operator action, not an attacker's.
 */
export class LoginThrottle {
	#failures: number[] = [];
	readonly #maxFailures: number;
	readonly #windowMs: number;
	readonly #now: () => number;

	constructor(options: { maxFailures?: number; windowMs?: number; now?: () => number } = {}) {
		this.#maxFailures = options.maxFailures ?? 5;
		this.#windowMs = options.windowMs ?? 15 * 60_000;
		this.#now = options.now ?? Date.now;
	}

	/** Seconds until another attempt is allowed, or 0 when attempts are open. */
	retryAfterSeconds(): number {
		this.#prune();
		const oldest = this.#failures[0];
		if (this.#failures.length < this.#maxFailures || oldest === undefined) return 0;
		return Math.max(1, Math.ceil((oldest + this.#windowMs - this.#now()) / 1000));
	}

	recordFailure(): void {
		this.#failures.push(this.#now());
	}

	reset(): void {
		this.#failures = [];
	}

	#prune(): void {
		const cutoff = this.#now() - this.#windowMs;
		this.#failures = this.#failures.filter((at) => at > cutoff);
	}
}
