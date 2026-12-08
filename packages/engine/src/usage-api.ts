// The engine's read-only reports: the dashboard overview and the usage summary.

import type { Overview, UsageSummary } from "@factory/contracts";
import type { EngineContext } from "./context.ts";
import { read } from "./unit-of-work.ts";
import { loadOverview, loadUsageSummary } from "./usage.ts";

export class UsageApi {
	readonly #ctx: EngineContext;

	constructor(ctx: EngineContext) {
		this.#ctx = ctx;
	}

	summary(range: { from?: string; to?: string } = {}): Promise<UsageSummary> {
		return read(this.#ctx, (db) => loadUsageSummary(db, range, this.#ctx.now()));
	}

	overview(): Promise<Overview> {
		return read(this.#ctx, (db) => loadOverview(db, this.#ctx.now()));
	}
}
