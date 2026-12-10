// With two jobs at once (#55), some work must still happen one job at a time: steps of one run
// share its worktree, and worktree setup changes the main checkout's refs.

/** Runs work one at a time per key, in arrival order; different keys run side by side. */
export class KeyedLock {
	readonly #tails = new Map<string, Promise<unknown>>();

	async run<T>(key: string, work: () => Promise<T>): Promise<T> {
		const before = this.#tails.get(key) ?? Promise.resolve();
		const mine = before.catch(() => undefined).then(work);
		// The tail never rejects, so a failed job does not fail the next one in line.
		const tail = mine.catch(() => undefined);
		this.#tails.set(key, tail);
		try {
			return await mine;
		} finally {
			if (this.#tails.get(key) === tail) this.#tails.delete(key);
		}
	}
}
