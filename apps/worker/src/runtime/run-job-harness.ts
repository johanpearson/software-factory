import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { JobResult, WorkerEvent } from "@factory/contracts";
import { createLogger, Redactor } from "@factory/secrets";
import type { WorkerApi } from "../api-client.ts";
import { KeyedLock } from "./keyed-lock.ts";
import { RoleRegistry } from "./role-files.ts";
import type { RunJobDeps } from "./run-job.ts";
import { TOOL_PROFILES } from "./tool-profiles.ts";

export const msg = (m: unknown) => m as SDKMessage;
export const usage = {
	input_tokens: 1,
	output_tokens: 1,
	cache_read_input_tokens: 0,
	cache_creation_input_tokens: 0,
};
export const result = (extra: object = {}) => ({
	type: "result",
	subtype: "success",
	is_error: false,
	result: "all done",
	duration_ms: 10,
	total_cost_usd: 0.001,
	usage,
	modelUsage: { haiku: {} },
	...extra,
});
export const init = (tools: string[]) => ({ type: "system", subtype: "init", tools });
export const authorTools = [...TOOL_PROFILES.author.tools];

export function harness(
	messages: unknown[] = [init(authorTools), result()],
	api: Partial<WorkerApi> = {},
) {
	const completed: JobResult[] = [];
	const events: WorkerEvent[] = [];
	const sessions: { prompt: string; cwd?: string }[] = [];
	const fullApi: WorkerApi = {
		lease: async () => ({ job: null }),
		heartbeat: async () => ({ leaseExpiresAt: new Date().toISOString(), cancelRequested: false }),
		postEvents: async (_id, e) => void events.push(...e),
		complete: async (_id, r) => {
			completed.push(r);
			return { applied: true };
		},
		requestApproval: async () => ({ approvalId: "a", status: "pending", decisionReason: null }),
		getApproval: async () => ({ approvalId: "a", status: "pending", decisionReason: null }),
		...api,
	};
	const deps: RunJobDeps = {
		api: fullApi,
		roles: new RoleRegistry(
			new Map([
				["product_manager", { profile: "author", model: "sonnet", prompt: "You are a PM." }],
			]),
		),
		startSession: ({ prompt, options }) => {
			sessions.push({ prompt, cwd: options.cwd });
			return (async function* () {
				for (const m of messages) yield msg(m);
			})();
		},
		workerEnv: { PATH: "/usr/bin", HOME: "/home/op" },
		repoDir: "/home/op/repo",
		workspacesRoot: "/home/op/factory/workspaces",
		log: createLogger({ name: "test", redactor: new Redactor(), level: "silent" }),
		lock: new KeyedLock(),
		prepareWorktree: async ({ runId, workspacesRoot }) => ({
			path: `${workspacesRoot}/${runId}`,
			branch: `factory/run-${runId}`,
		}),
		listWorkspaces: () => [],
	};
	return { deps, completed, events, sessions };
}
