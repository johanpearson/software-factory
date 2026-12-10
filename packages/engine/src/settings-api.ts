// The engine's settings commands: worker concurrency and quiet hours (#55).

import type { WorkerSettings } from "@factory/contracts";
import type { Actor, EngineContext } from "./context.ts";
import { read, transaction } from "./unit-of-work.ts";
import { loadWorkerSettings, saveWorkerSettings } from "./worker-settings.ts";

export class SettingsApi {
	readonly #ctx: EngineContext;

	constructor(ctx: EngineContext) {
		this.#ctx = ctx;
	}

	worker(): Promise<WorkerSettings> {
		return read(this.#ctx, loadWorkerSettings);
	}

	/** Takes effect at the next lease request; jobs already running finish. */
	updateWorker(settings: WorkerSettings, actor: Actor): Promise<WorkerSettings> {
		return transaction(this.#ctx, (tx) => saveWorkerSettings(this.#ctx, tx, settings, actor));
	}
}
