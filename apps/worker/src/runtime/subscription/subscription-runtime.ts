// The claude-code/subscription adapter: the one place the worker calls the Agent SDK (ADR 0001,
// ADR 0014). The rest of the worker sees only AgentRuntime.
import { type Options, query, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { AgentRuntime } from "@factory/ai-gateway";
import { runSession } from "./run-session.ts";
import { buildSessionOptions } from "./session-options.ts";
import { SUBSCRIPTION_PROFILE } from "./usage.ts";

/** The SDK's `query()`. Tests pass a fake that yields recorded messages. */
export type StartSession = (input: {
	prompt: string;
	options: Options;
}) => AsyncIterable<SDKMessage>;

export interface SubscriptionRuntimeOptions {
	/** The worker's environment; each session gets only the allow-listed part (session-env.ts). */
	workerEnv: NodeJS.ProcessEnv;
	startSession?: StartSession;
}

export function createSubscriptionRuntime(options: SubscriptionRuntimeOptions): AgentRuntime {
	const startSession = options.startSession ?? ((input) => query(input));
	return {
		profile: SUBSCRIPTION_PROFILE,
		async run(request, io) {
			const { workspace } = request;
			const sessionOptions = buildSessionOptions({
				profile: request.tools,
				runId: workspace.runId,
				declaredPaths: workspace.declaredPaths,
				cwd: workspace.cwd,
				workerEnv: options.workerEnv,
				otherPaths: workspace.otherPaths,
				model: request.execution.model,
				rolePrompt: request.rolePrompt,
				maxTurns: request.maxTurns,
				canUseTool: request.approveTool,
				signal: io.signal,
			});
			return runSession({
				stream: startSession({ prompt: request.prompt, options: sessionOptions }),
				profile: request.tools,
				role: request.role,
				runtimeProfile: request.execution.runtimeProfile,
				emit: io.emit,
				onInit: io.onInit,
			});
		},
	};
}
