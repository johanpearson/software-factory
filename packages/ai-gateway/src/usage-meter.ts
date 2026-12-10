import type { UsageReport } from "@factory/contracts";
import type { RuntimeProfileId } from "./agent-runtime.ts";

/**
 * Turns what a runtime reports at the end of a session into the factory's usage record. Each
 * adapter has its own, because each runtime reports usage in its own shape.
 */
export interface UsageMeter<RuntimeReport> {
	/** `runtimeProfile` is the one the lease named; the adapter's own when absent. */
	measure(
		report: RuntimeReport,
		attribution: { role?: string; runtimeProfile?: RuntimeProfileId },
	): UsageReport;
}
