import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { UsageReport, WorkerEvent } from "@factory/contracts";
import { assertInitTools } from "./init-tools.ts";
import type { ToolProfile } from "./tool-profiles.ts";
import { errorText, usageFromResult } from "./usage.ts";

/** How one agent session ended. The caller maps it to a job result. */
export type SessionOutcome =
	| { kind: "completed"; result: string; usage: UsageReport }
	// The Pro plan's limit was hit. The job is paused and requeued, not failed (10 §4).
	| { kind: "usage_limit"; resetsAt?: Date; usage: UsageReport }
	| { kind: "failed"; error: string; usage: UsageReport };

export interface RunSessionInput {
	/** The SDK's `query()` stream, injected so tests need no real session. */
	stream: AsyncIterable<SDKMessage>;
	profile: ToolProfile;
	role?: string;
	emit: (event: WorkerEvent) => void | Promise<void>;
	/** Called once with the tools the session actually has, for the log. */
	onInit?: (info: { tools: readonly string[]; missing: readonly string[] }) => void;
}

const MAX_TEXT = 4000;
const clip = (text: string) => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text);

/**
 * Drives one session to its end. Throws {@link ToolPolicyError} (and stops reading the stream)
 * if the session exposes tools beyond its profile.
 */
export async function runSession(input: RunSessionInput): Promise<SessionOutcome> {
	let limitResetsAt: Date | undefined;
	let limited = false;
	let initModel: string | undefined;

	for await (const msg of input.stream) {
		switch (msg.type) {
			case "system":
				if (msg.subtype === "init") {
					initModel = msg.model;
					const { missing } = assertInitTools(msg.tools, input.profile);
					input.onInit?.({ tools: msg.tools, missing });
					await input.emit({ kind: "note", data: { event: "session_init", tools: msg.tools } });
				}
				break;
			case "assistant":
				for (const block of msg.message.content) {
					if (block.type === "text" && block.text.trim()) {
						await input.emit({ kind: "agent_message", data: { text: clip(block.text) } });
					} else if (block.type === "tool_use") {
						await input.emit({
							kind: "tool_call",
							data: { tool: block.name, input: clip(JSON.stringify(block.input)) },
						});
					}
				}
				if (msg.error === "rate_limit") limited = true;
				break;
			case "rate_limit_event":
				if (msg.rate_limit_info.status === "rejected") {
					limited = true;
					const at = msg.rate_limit_info.resetsAt;
					if (at !== undefined) limitResetsAt = new Date(at * 1000);
				}
				break;
			case "result": {
				const usage = usageFromResult(msg, input.role);
				// Kept on the run so "which model really ran" (#108) can be answered from the dashboard's
				// events, not from a log that rotates away.
				await input.emit({
					kind: "note",
					data: {
						event: "session_models",
						initModel: initModel ?? null,
						recordedModel: usage.model ?? null,
						modelUsage: msg.modelUsage,
					},
				});
				await input.emit({ kind: "usage", data: usage });
				if (usage.success)
					return { kind: "completed", result: msg.subtype === "success" ? msg.result : "", usage };
				if (limited) return { kind: "usage_limit", resetsAt: limitResetsAt, usage };
				return { kind: "failed", error: errorText(msg), usage };
			}
			default:
				break;
		}
	}
	throw new Error("session ended without a result message");
}
