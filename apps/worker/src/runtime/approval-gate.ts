import type { CanUseTool } from "@anthropic-ai/claude-agent-sdk";
import type { WorkerApi } from "../api-client.ts";

export interface ApprovalGateOptions {
	api: Pick<WorkerApi, "requestApproval" | "getApproval">;
	stepRunId: string;
	pollMs?: number;
	/** Gives up and denies; the API expires the request on its own clock as well. */
	timeoutMs?: number;
	sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

const MAX_SUMMARY = 1000;

const sleepUnlessAborted = (ms: number, signal: AbortSignal) =>
	new Promise<void>((resolve) => {
		const timer = setTimeout(resolve, ms);
		signal.addEventListener(
			"abort",
			() => {
				clearTimeout(timer);
				resolve();
			},
			{ once: true },
		);
	});

/**
 * `canUseTool` for a session: a tool its profile does not pre-approve becomes an approval the
 * operator decides. Every failure path denies. Nothing here can grant a tool by itself.
 */
export function createApprovalGate(options: ApprovalGateOptions): CanUseTool {
	const pollMs = options.pollMs ?? 2000;
	const timeoutMs = options.timeoutMs ?? 30 * 60_000;
	const sleep = options.sleep ?? sleepUnlessAborted;

	return async (toolName, input, { signal }) => {
		const deny = (message: string) => ({ behavior: "deny" as const, message });
		try {
			const summary = `${toolName} ${JSON.stringify(input)}`.slice(0, MAX_SUMMARY);
			const { approvalId } = await options.api.requestApproval(options.stepRunId, {
				tool: toolName,
				summary,
				risk: toolName === "Bash" ? "high" : "medium",
			});
			const deadline = Date.now() + timeoutMs;
			while (!signal.aborted && Date.now() < deadline) {
				const status = await options.api.getApproval(options.stepRunId, approvalId);
				if (status.status === "approved")
					return { behavior: "allow" as const, updatedInput: input };
				if (status.status !== "pending") {
					return deny(
						`The operator did not approve ${toolName} (${status.status}${status.decisionReason ? `: ${status.decisionReason}` : ""}).`,
					);
				}
				await sleep(pollMs, signal);
			}
			return deny(`No approval for ${toolName} arrived in time.`);
		} catch {
			return deny(`${toolName} needs operator approval, which could not be requested.`);
		}
	};
}
