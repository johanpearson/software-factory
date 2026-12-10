import type { UsageReport } from "@factory/contracts";

/**
 * Turns what a runtime reports at the end of a session into the factory's usage record. Each
 * adapter has its own, because each runtime reports usage in its own shape.
 */
export interface UsageMeter<RuntimeReport> {
	measure(report: RuntimeReport, attribution: { role?: string }): UsageReport;
}
