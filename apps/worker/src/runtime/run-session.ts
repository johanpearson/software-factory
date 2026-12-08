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

/** What the stream has told us so far; the result message needs it to classify the end. */
interface SessionState {
	input: RunSessionInput;
	limited: boolean;
	limitResetsAt?: Date;
	initModel?: string;
}

type Of<T extends SDKMessage["type"]> = Extract<SDKMessage, { type: T }>;
type Handled = SessionOutcome | undefined;

async function onSystem(state: SessionState, msg: Of<"system">): Promise<Handled> {
	if (msg.subtype !== "init") return undefined;
	const { input } = state;
	state.initModel = msg.model;
	const { missing } = assertInitTools(msg.tools, input.profile);
	input.onInit?.({ tools: msg.tools, missing });
	await input.emit({ kind: "note", data: { event: "session_init", tools: msg.tools } });
	return undefined;
}

type AssistantBlock = Of<"assistant">["message"]["content"][number];

/** The event an assistant content block becomes, or none for blocks the log does not keep. */
function eventForBlock(block: AssistantBlock): WorkerEvent | undefined {
	if (block.type === "text" && block.text.trim()) {
		return { kind: "agent_message", data: { text: clip(block.text) } };
	}
	if (block.type === "tool_use") {
		return {
			kind: "tool_call",
			data: { tool: block.name, input: clip(JSON.stringify(block.input)) },
		};
	}
	return undefined;
}

async function onAssistant(state: SessionState, msg: Of<"assistant">): Promise<Handled> {
	for (const block of msg.message.content) {
		const event = eventForBlock(block);
		if (event) await state.input.emit(event);
	}
	if (msg.error === "rate_limit") state.limited = true;
	return undefined;
}

async function onRateLimit(state: SessionState, msg: Of<"rate_limit_event">): Promise<Handled> {
	if (msg.rate_limit_info.status !== "rejected") return undefined;
	state.limited = true;
	const at = msg.rate_limit_info.resetsAt;
	if (at !== undefined) state.limitResetsAt = new Date(at * 1000);
	return undefined;
}

async function onResult(state: SessionState, msg: Of<"result">): Promise<Handled> {
	const usage = usageFromResult(msg, state.input.role);
	// Kept on the run so "which model really ran" (#108) can be answered from the dashboard's
	// events, not from a log that rotates away.
	await state.input.emit({
		kind: "note",
		data: {
			event: "session_models",
			initModel: state.initModel ?? null,
			recordedModel: usage.model ?? null,
			modelUsage: msg.modelUsage,
		},
	});
	await state.input.emit({ kind: "usage", data: usage });
	if (usage.success) {
		return { kind: "completed", result: msg.subtype === "success" ? msg.result : "", usage };
	}
	if (state.limited) return { kind: "usage_limit", resetsAt: state.limitResetsAt, usage };
	return { kind: "failed", error: errorText(msg), usage };
}

type Handlers = {
	[K in "system" | "assistant" | "rate_limit_event" | "result"]: (
		state: SessionState,
		msg: Of<K>,
	) => Promise<Handled>;
};

const handlers: Handlers = {
	system: onSystem,
	assistant: onAssistant,
	rate_limit_event: onRateLimit,
	result: onResult,
};

/** Messages the session log has no use for (partial deltas, status pings) are skipped. */
function dispatch(state: SessionState, msg: SDKMessage): Promise<Handled> {
	if (!(msg.type in handlers)) return Promise.resolve(undefined);
	const handle = handlers[msg.type as keyof Handlers] as (
		s: SessionState,
		m: SDKMessage,
	) => Promise<Handled>;
	return handle(state, msg);
}

/**
 * Drives one session to its end. Throws {@link ToolPolicyError} (and stops reading the stream)
 * if the session exposes tools beyond its profile.
 */
export async function runSession(input: RunSessionInput): Promise<SessionOutcome> {
	const state: SessionState = { input, limited: false };
	for await (const msg of input.stream) {
		const outcome = await dispatch(state, msg);
		if (outcome) return outcome;
	}
	throw new Error("session ended without a result message");
}
