import type { WorkerEvent } from "@factory/contracts";

/**
 * Batches events so a chatty session does not become one HTTP call per tool call. Batches are
 * sent one at a time and in order. The first send error is kept and rethrown by `flush`, so the
 * job runner learns about a lost lease at its next checkpoint.
 */
export class EventSink {
	readonly #send: (events: WorkerEvent[]) => Promise<void>;
	readonly #maxBatch: number;
	#buffer: WorkerEvent[] = [];
	#chain: Promise<void> = Promise.resolve();
	#error: unknown;

	constructor(send: (events: WorkerEvent[]) => Promise<void>, maxBatch = 20) {
		this.#send = send;
		this.#maxBatch = maxBatch;
	}

	push(event: WorkerEvent): void {
		this.#buffer.push(event);
		if (this.#buffer.length >= this.#maxBatch) this.#dispatch();
	}

	async flush(): Promise<void> {
		this.#dispatch();
		await this.#chain;
		if (this.#error !== undefined) throw this.#error;
	}

	#dispatch(): void {
		if (this.#buffer.length === 0) return;
		const batch = this.#buffer;
		this.#buffer = [];
		this.#chain = this.#chain.then(async () => {
			if (this.#error !== undefined) return;
			try {
				await this.#send(batch);
			} catch (err) {
				this.#error = err;
			}
		});
	}
}
