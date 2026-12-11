// The API routes each agent step when it leases it (#203); the worker runs only what it was told,
// on the one runtime it has.
import type { AgentRuntime } from "@factory/ai-gateway";
import type { Execution, JobLease, JobResult } from "@factory/contracts";
import { failed } from "./session-result.ts";

const OLDER_API =
	"the API sent no routing for this step; restart the API so it runs the same version as the worker";
const NO_ROUTE = "the API routed no runtime profile and model for this step";

/**
 * The lease's execution, or the failed result for a lease the worker cannot honour. Only a lease
 * from an API older than the worker can succeed on a retry, once the API runs the new code.
 */
export function routedExecution(
	lease: JobLease,
	runtime: Pick<AgentRuntime, "profile">,
): Execution | { result: JobResult } {
	const { execution } = lease;
	if (execution === undefined) return { result: failed(OLDER_API, true) };
	if (execution === null) return { result: failed(NO_ROUTE, false) };
	if (execution.runtimeProfile === runtime.profile) return execution;
	const problem = `this worker runs ${runtime.profile}, not ${execution.runtimeProfile}`;
	return { result: failed(problem, false) };
}
