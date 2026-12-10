// The engine's read-only reports: the dashboard overview, the usage summary and the cost report.

import type { CostReport, Overview, UsageSummary } from "@factory/contracts";
import type { Db, EngineContext } from "./context.ts";
import { loadCostReport } from "./cost.ts";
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

	cost(): Promise<CostReport> {
		return this.#readAtNow(loadCostReport);
	}

	overview(): Promise<Overview> {
		return this.#readAtNow(loadOverview);
	}

	/** Reports that cover the periods up to the engine's clock. */
	#readAtNow<T>(load: (db: Db, now: Date) => Promise<T>): Promise<T> {
		return read(this.#ctx, (db) => load(db, this.#ctx.now()));
	}
}
