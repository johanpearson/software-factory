import { z } from "zod";
import { ArtefactRef } from "./approvals.ts";

// Wire contracts between the API and the pull-based worker (issue #10, 02 Â§3).

export const WORKER_TOKEN_PREFIX = "fwt_";

/** Longest a lease request may hold the connection open. Keeps proxies and timeouts out of play. */
export const MAX_LEASE_WAIT_SECONDS = 25;

export const WorkerCapabilities = z.strictObject({
	os: z.string().max(64).optional(),
	runtimeProfiles: z.array(z.string().max(100)).max(20).default([]),
	tools: z.array(z.string().max(100)).max(50).default([]),
});
export type WorkerCapabilities = z.infer<typeof WorkerCapabilities>;

export const EnrolmentCodeView = z.object({
	// Shown once; only its hash is stored.
	code: z.string(),
	expiresAt: z.iso.datetime(),
});
export type EnrolmentCodeView = z.infer<typeof EnrolmentCodeView>;

export const EnrolWorkerRequest = z.strictObject({
	code: z.string().min(1).max(200),
	name: z.string().trim().min(1).max(100),
	capabilities: WorkerCapabilities.default({ runtimeProfiles: [], tools: [] }),
});
export type EnrolWorkerRequest = z.infer<typeof EnrolWorkerRequest>;

export const EnrolWorkerResponse = z.object({
	workerId: z.uuid(),
	// Shown once; only its hash is stored.
	token: z.string(),
});
export type EnrolWorkerResponse = z.infer<typeof EnrolWorkerResponse>;

export const WorkerView = z.object({
	id: z.uuid(),
	name: z.string(),
	capabilities: z.record(z.string(), z.unknown()),
	enrolledAt: z.iso.datetime(),
	lastHeartbeatAt: z.iso.datetime().nullable(),
	revokedAt: z.iso.datetime().nullable(),
});
export type WorkerView = z.infer<typeof WorkerView>;

export const LeaseRequest = z.strictObject({
	waitSeconds: z.number().int().min(0).max(MAX_LEASE_WAIT_SECONDS).default(20),
});
export type LeaseRequest = z.infer<typeof LeaseRequest>;

/** What the worker needs to run one step. `step` is the pinned step definition. */
/**
 * Who runs a session and who pays for it. Subscription only (ADR 0014): adding a profile here
 * needs a new ADR.
 */
export const RuntimeProfile = z.enum(["claude-code/subscription"]);
export type RuntimeProfile = z.infer<typeof RuntimeProfile>;

/** The profile and model the API routed an agent step to when it leased it (#203). */
export const Execution = z.strictObject({
	runtimeProfile: RuntimeProfile,
	model: z.string().min(1),
});
export type Execution = z.infer<typeof Execution>;

export const JobLease = z.object({
	stepRunId: z.uuid(),
	runId: z.uuid(),
	stepKey: z.string(),
	attempt: z.number().int().positive(),
	step: z.unknown(),
	// Set for a merge step: the commit its approval covers, or null if none could be found.
	merge: z.strictObject({ approvedCommit: z.string().nullable() }).optional(),
	runContext: z.record(z.string(), z.unknown()),
	// Set for an agent step: the worker runs exactly this. Null for a merge step, or when the API
	// has no route for the step's role; the worker then fails an agent step without a retry.
	// Absent only from an API older than #203, which a restart of the API fixes.
	execution: Execution.nullable().optional(),
	leaseExpiresAt: z.iso.datetime(),
	// The worker must heartbeat well inside this window.
	leaseSeconds: z.number().int().positive(),
});
export type JobLease = z.infer<typeof JobLease>;

/** `job` is null when the wait ended with nothing to do; the worker polls again. */
export const LeaseResponse = z.object({ job: JobLease.nullable() });
export type LeaseResponse = z.infer<typeof LeaseResponse>;

export const HeartbeatResponse = z.object({
	leaseExpiresAt: z.iso.datetime(),
	// The operator cancelled the run; stop and report `cancelled`.
	cancelRequested: z.boolean(),
});
export type HeartbeatResponse = z.infer<typeof HeartbeatResponse>;

/**
 * One agent session's usage, posted as a `usage` event. Subscription sessions carry a notional
 * cost only (`costBasis: "list"`), never a billed one (domain model invariant 4).
 */
export const UsageReport = z.strictObject({
	billingType: z.enum(["subscription", "metered"]),
	provider: z.string().min(1),
	runtimeProfile: z.string().min(1),
	role: z.string().optional(),
	model: z.string().optional(),
	inputTokens: z.int().min(0),
	outputTokens: z.int().min(0),
	cacheReadTokens: z.int().min(0),
	cacheWriteTokens: z.int().min(0),
	estimatedCostUsd: z.number().min(0),
	durationMs: z.int().min(0),
	success: z.boolean(),
	error: z.string().optional(),
});
export type UsageReport = z.infer<typeof UsageReport>;

export const workerEventKinds = [
	"agent_message",
	"tool_call",
	"command_output",
	"usage",
	"note",
] as const;

const MAX_EVENT_DATA_BYTES = 64 * 1024;

const FreeformData = z
	.record(z.string(), z.unknown())
	.refine((d) => JSON.stringify(d).length <= MAX_EVENT_DATA_BYTES, "event data too large");

const logEvent = <K extends string>(kind: K) =>
	z.strictObject({ kind: z.literal(kind), data: FreeformData });

// `usage` is the one kind the engine reads, so its shape is checked here. The others are log
// lines for the run's event stream.
export const WorkerEvent = z.discriminatedUnion("kind", [
	z.strictObject({ kind: z.literal("usage"), data: UsageReport }),
	logEvent("agent_message"),
	logEvent("tool_call"),
	logEvent("command_output"),
	logEvent("note"),
]);
export type WorkerEvent = z.infer<typeof WorkerEvent>;

export const PostEventsRequest = z.strictObject({
	events: z.array(WorkerEvent).min(1).max(100),
});
export type PostEventsRequest = z.infer<typeof PostEventsRequest>;

/** How the worker ended its attempt. Retries and routing stay with the engine. */
export const JobResult = z.discriminatedUnion("status", [
	z.strictObject({
		status: z.literal("completed"),
		outcome: z.string().min(1).max(100),
		output: z.unknown().optional(),
		// Files the worker committed and pushed for the step's `produces` (ADR 0007). The engine
		// binds them to a later approval (#43).
		artefacts: z.array(ArtefactRef).default([]),
	}),
	z.strictObject({
		status: z.literal("failed"),
		error: z.string().min(1).max(4000),
		retryable: z.boolean().default(true),
	}),
	// The worker stopped because the heartbeat said `cancelRequested`.
	z.strictObject({ status: z.literal("cancelled") }),
	// The subscription's usage limit was hit. The engine requeues the step after `resumeAt`
	// without spending a retry. Without a reset time it waits DEFAULT_PAUSE_SECONDS.
	z.strictObject({
		status: z.literal("paused"),
		resumeAt: z.iso.datetime().optional(),
		reason: z.string().min(1).max(500),
	}),
]);
export type JobResult = z.infer<typeof JobResult>;

export const CompleteJobResponse = z.object({
	applied: z.boolean(),
	reason: z.string().optional(),
});
export type CompleteJobResponse = z.infer<typeof CompleteJobResponse>;

/** Pause bounds: a missing or absurd reset time must not park a step forever or spin it. */
export const DEFAULT_PAUSE_SECONDS = 30 * 60;
export const MIN_PAUSE_SECONDS = 60;
export const MAX_PAUSE_SECONDS = 7 * 24 * 3600;

// A session wants to use a tool its profile does not pre-approve (09 §2). The worker only asks;
// the operator decides, and the worker reads the outcome back.
export const ToolApprovalRequest = z.strictObject({
	tool: z.string().min(1).max(100),
	/** What the tool call would do, as the worker's own one-line summary. */
	summary: z.string().min(1).max(1000),
	risk: z.enum(["low", "medium", "high"]).default("medium"),
});
export type ToolApprovalRequest = z.infer<typeof ToolApprovalRequest>;

export const ToolApprovalStatus = z.object({
	approvalId: z.uuid(),
	status: z.string(),
	decisionReason: z.string().nullable(),
});
export type ToolApprovalStatus = z.infer<typeof ToolApprovalStatus>;
