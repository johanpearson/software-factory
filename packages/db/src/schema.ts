// Schema v1 for the walking skeleton (issue #6). See docs/phase-0/05-domain-model.md.
//
// Status and kind columns are text with CHECK constraints instead of Postgres enums:
// adding a value to an enum cannot run inside a transaction, which makes migrations awkward.
import { sql } from "drizzle-orm";
import {
	bigint,
	boolean,
	check,
	index,
	integer,
	jsonb,
	numeric,
	pgTable,
	primaryKey,
	text,
	timestamp,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const createdAt = () => ts("created_at").notNull().defaultNow();

function oneOf(column: string, values: readonly string[]) {
	return sql.raw(`${column} in (${values.map((v) => `'${v}'`).join(", ")})`);
}

export const runStatuses = [
	"pending",
	"running",
	"waiting_approval",
	// Cancel requested; waiting for the worker to stop the active step (cooperative cancel).
	"cancelling",
	"succeeded",
	"failed",
	// The operator said no at an approval. A normal outcome, so not a failure.
	"rejected",
	"cancelled",
] as const;

export const stepStatuses = [
	"pending",
	"queued",
	"running",
	"waiting_approval",
	"succeeded",
	"failed",
	"cancelled",
	// Stopped by a usage limit; the engine queues a fresh attempt. Not a failure.
	"paused",
] as const;

// docs/phase-0/07-lifecycle-and-approvals.md §4
export const approvalKinds = [
	"stage_gate",
	"merge",
	"capability_trust",
	"sensitive_permission",
	"destructive_operation",
	"budget_exceed",
	"infrastructure_change",
	"production_deploy",
] as const;

export const approvalStatuses = [
	"pending",
	"approved",
	"rejected",
	"changes_requested",
	// The referenced artefacts changed after the request; a new approval is requested.
	"invalidated",
	"expired",
	// The run was cancelled while the approval was pending; nobody decided.
	"cancelled",
] as const;

export const ideaStatuses = ["captured", "assessing", "accepted", "rejected"] as const;
export const riskLevels = ["low", "medium", "high"] as const;
export const actorTypes = ["operator", "worker", "system"] as const;
export const billingTypes = ["subscription", "metered"] as const;
export const leaseEndReasons = [
	"completed",
	"failed",
	"expired",
	"cancelled",
	"revoked",
	"paused",
] as const;

// Workflow definitions are data (docs/spikes/2026-12-02-dbos-vs-own-engine.md). A row is
// immutable once a run references it; a changed definition is a new version.
// An idea before it is a product (domain model 05). Its documents live in git; this row holds
// state and the headline numbers copied from the approved assessment, so the list needs no git read.
export const idea = pgTable(
	"idea",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		title: text("title").notNull(),
		description: text("description").notNull().default(""),
		status: text("status").notNull().default("captured"),
		tags: text("tags").array().notNull().default(sql`'{}'::text[]`),
		// Where the idea came from, for example "manual".
		source: text("source").notNull().default("manual"),
		// Copied from the approved opportunity assessment; null until there is one.
		verdict: text("verdict"),
		score: integer("score"),
		// The latest assessment run, so the UI can link to it.
		assessmentRunId: uuid("assessment_run_id").references(() => workflowRun.id),
		createdAt: createdAt(),
		updatedAt: ts("updated_at").notNull().defaultNow(),
	},
	(t) => [
		check("idea_status_ck", oneOf("status", ideaStatuses)),
		check("idea_score_ck", sql`${t.score} is null or ${t.score} between 0 and 100`),
		index("idea_status_idx").on(t.status),
	],
);

export const workflowDefinition = pgTable(
	"workflow_definition",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		key: text("key").notNull(),
		version: integer("version").notNull(),
		hash: text("hash").notNull(),
		definition: jsonb("definition").notNull(),
		createdAt: createdAt(),
	},
	(t) => [
		uniqueIndex("workflow_definition_key_version_uq").on(t.key, t.version),
		check("workflow_definition_version_ck", sql`${t.version} > 0`),
	],
);

export const workflowRun = pgTable(
	"workflow_run",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		// Pins the run to one definition version (domain model invariant 1).
		definitionId: uuid("definition_id")
			.notNull()
			.references(() => workflowDefinition.id),
		status: text("status").notNull().default("pending"),
		currentStepKey: text("current_step_key"),
		context: jsonb("context").notNull().default({}),
		error: text("error"),
		// Set when the operator tidies a finished run away. Runs cannot be deleted (run_event and
		// audit_event are append-only), so lists hide archived runs instead.
		archivedAt: ts("archived_at"),
		createdAt: createdAt(),
		updatedAt: ts("updated_at").notNull().defaultNow(),
		startedAt: ts("started_at"),
		finishedAt: ts("finished_at"),
	},
	(t) => [
		check("workflow_run_status_ck", oneOf("status", runStatuses)),
		check(
			"workflow_run_archived_ck",
			sql`${t.archivedAt} is null or ${t.status} in ('succeeded', 'failed', 'rejected', 'cancelled')`,
		),
		index("workflow_run_status_idx").on(t.status),
	],
);

export const stepRun = pgTable(
	"step_run",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		runId: uuid("run_id")
			.notNull()
			.references(() => workflowRun.id),
		stepKey: text("step_key").notNull(),
		status: text("status").notNull().default("pending"),
		attempt: integer("attempt").notNull().default(1),
		deadline: ts("deadline"),
		input: jsonb("input"),
		output: jsonb("output"),
		error: text("error"),
		createdAt: createdAt(),
		updatedAt: ts("updated_at").notNull().defaultNow(),
		startedAt: ts("started_at"),
		finishedAt: ts("finished_at"),
	},
	(t) => [
		uniqueIndex("step_run_run_step_attempt_uq").on(t.runId, t.stepKey, t.attempt),
		check("step_run_status_ck", oneOf("status", stepStatuses)),
		check("step_run_attempt_ck", sql`${t.attempt} > 0`),
	],
);

// Append-only: the app role may only INSERT and SELECT (see the roles migration).
export const runEvent = pgTable(
	"run_event",
	{
		id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
		runId: uuid("run_id")
			.notNull()
			.references(() => workflowRun.id),
		stepRunId: uuid("step_run_id").references(() => stepRun.id),
		type: text("type").notNull(),
		payload: jsonb("payload").notNull().default({}),
		occurredAt: ts("occurred_at").notNull().defaultNow(),
	},
	(t) => [index("run_event_run_idx").on(t.runId, t.id)],
);

// One row per artefact version: the content stays in git (ADR 0007).
export const artefact = pgTable(
	"artefact",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		type: text("type").notNull(),
		repo: text("repo").notNull(),
		path: text("path").notNull(),
		commitSha: text("commit_sha").notNull(),
		contentHash: text("content_hash").notNull(),
		// The branch the worker pushed the commit to, so "has it changed since the request" watches
		// the branch the document lives on. Null means the repository's default branch.
		ref: text("ref"),
		title: text("title"),
		runId: uuid("run_id").references(() => workflowRun.id),
		stepRunId: uuid("step_run_id").references(() => stepRun.id),
		createdAt: createdAt(),
	},
	(t) => [
		uniqueIndex("artefact_repo_path_commit_uq").on(t.repo, t.path, t.commitSha),
		check("artefact_commit_sha_ck", sql`${t.commitSha} ~ '^[0-9a-f]{40}([0-9a-f]{24})?$'`),
		// The ref ends up in a URL query, so it is limited to what a branch name needs.
		check("artefact_ref_ck", sql`${t.ref} is null or ${t.ref} ~ '^[A-Za-z0-9._/-]{1,250}$'`),
	],
);

export const approval = pgTable(
	"approval",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		kind: text("kind").notNull(),
		status: text("status").notNull().default("pending"),
		requestedAction: text("requested_action").notNull(),
		reason: text("reason").notNull(),
		context: jsonb("context").notNull().default({}),
		diffSummary: text("diff_summary"),
		risk: text("risk").notNull(),
		riskNotes: jsonb("risk_notes").notNull().default([]),
		runId: uuid("run_id").references(() => workflowRun.id),
		stepRunId: uuid("step_run_id").references(() => stepRun.id),
		decisionReason: text("decision_reason"),
		approver: text("approver"),
		// Set only when an approved auto-approval rule decided (CLAUDE.md hard rules).
		autoApprovalRule: text("auto_approval_rule"),
		requestedAt: ts("requested_at").notNull().defaultNow(),
		decidedAt: ts("decided_at"),
		expiresAt: ts("expires_at"),
	},
	(t) => [
		check("approval_kind_ck", oneOf("kind", approvalKinds)),
		check("approval_status_ck", oneOf("status", approvalStatuses)),
		check("approval_risk_ck", oneOf("risk", riskLevels)),
		// A decision always records who made it and when.
		check(
			"approval_decided_ck",
			sql`(${t.status} in ('approved', 'rejected', 'changes_requested')) = (${t.decidedAt} is not null and ${t.approver} is not null)`,
		),
		// High-risk kinds are never auto-approved (07 §4 rule 1).
		check(
			"approval_no_auto_high_risk_ck",
			sql`${t.autoApprovalRule} is null or ${t.risk} <> 'high'`,
		),
		index("approval_status_idx").on(t.status),
	],
);

// Binds an approval to exact artefact versions (domain model invariant 2).
export const approvalArtefact = pgTable(
	"approval_artefact",
	{
		approvalId: uuid("approval_id")
			.notNull()
			.references(() => approval.id),
		artefactId: uuid("artefact_id")
			.notNull()
			.references(() => artefact.id),
	},
	(t) => [primaryKey({ columns: [t.approvalId, t.artefactId] })],
);

// Append-only: the app role may only INSERT and SELECT (see the roles migration).
export const auditEvent = pgTable(
	"audit_event",
	{
		id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
		occurredAt: ts("occurred_at").notNull().defaultNow(),
		actorType: text("actor_type").notNull(),
		actorId: text("actor_id").notNull(),
		action: text("action").notNull(),
		subjectType: text("subject_type"),
		subjectId: text("subject_id"),
		data: jsonb("data").notNull().default({}),
		requestId: text("request_id"),
	},
	(t) => [
		check("audit_event_actor_type_ck", oneOf("actor_type", actorTypes)),
		index("audit_event_subject_idx").on(t.subjectType, t.subjectId),
	],
);

// Browser sessions for the operator (issue #9). Only a hash of the cookie token is stored, so a
// database read does not yield a usable session. The CSRF token is not secret from the session
// holder; it is stored in clear so GET /auth/session can hand it back after a page reload.
export const operatorSession = pgTable(
	"operator_session",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		tokenHash: text("token_hash").notNull(),
		csrfToken: text("csrf_token").notNull(),
		createdAt: createdAt(),
		lastSeenAt: ts("last_seen_at").notNull().defaultNow(),
		expiresAt: ts("expires_at").notNull(),
		revokedAt: ts("revoked_at"),
	},
	(t) => [uniqueIndex("operator_session_token_hash_uq").on(t.tokenHash)],
);

export const worker = pgTable(
	"worker",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		name: text("name").notNull(),
		// Only a hash of the worker token is stored (06 security model).
		tokenHash: text("token_hash").notNull(),
		capabilities: jsonb("capabilities").notNull().default({}),
		enrolledAt: ts("enrolled_at").notNull().defaultNow(),
		lastHeartbeatAt: ts("last_heartbeat_at"),
		revokedAt: ts("revoked_at"),
	},
	(t) => [uniqueIndex("worker_token_hash_uq").on(t.tokenHash)],
);

// One-time codes the operator hands to a worker host. Only the hash is stored; a code works once
// and only before it expires (issue #10).
export const workerEnrolment = pgTable(
	"worker_enrolment",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		codeHash: text("code_hash").notNull(),
		createdAt: createdAt(),
		expiresAt: ts("expires_at").notNull(),
		usedAt: ts("used_at"),
		workerId: uuid("worker_id").references(() => worker.id),
	},
	(t) => [
		uniqueIndex("worker_enrolment_code_hash_uq").on(t.codeHash),
		check("worker_enrolment_used_ck", sql`(${t.usedAt} is null) = (${t.workerId} is null)`),
	],
);

export const jobLease = pgTable(
	"job_lease",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		stepRunId: uuid("step_run_id")
			.notNull()
			.references(() => stepRun.id),
		workerId: uuid("worker_id")
			.notNull()
			.references(() => worker.id),
		// Queue job id (pg-boss); text so the queue implementation can change.
		jobId: text("job_id").notNull(),
		leasedAt: ts("leased_at").notNull().defaultNow(),
		heartbeatAt: ts("heartbeat_at").notNull().defaultNow(),
		expiresAt: ts("expires_at").notNull(),
		endedAt: ts("ended_at"),
		endReason: text("end_reason"),
	},
	(t) => [
		// At most one live lease per step run.
		uniqueIndex("job_lease_active_uq").on(t.stepRunId).where(sql`${t.endedAt} is null`),
		check(
			"job_lease_end_reason_ck",
			sql`${t.endReason} is null or ${oneOf("end_reason", leaseEndReasons)}`,
		),
		check("job_lease_ended_ck", sql`(${t.endedAt} is null) = (${t.endReason} is null)`),
		index("job_lease_expires_idx").on(t.expiresAt).where(sql`${t.endedAt} is null`),
	],
);

// Every AI interaction yields a row, including subscription sessions and failures
// (domain model invariant 4).
export const usageRecord = pgTable(
	"usage_record",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		runId: uuid("run_id").references(() => workflowRun.id),
		stepRunId: uuid("step_run_id").references(() => stepRun.id),
		workerId: uuid("worker_id").references(() => worker.id),
		billingType: text("billing_type").notNull(),
		provider: text("provider").notNull(),
		model: text("model"),
		runtimeProfile: text("runtime_profile").notNull(),
		role: text("role"),
		inputTokens: integer("input_tokens").notNull().default(0),
		outputTokens: integer("output_tokens").notNull().default(0),
		cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
		cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
		// Notional cost for subscription sessions; billed_cost stays null for them.
		estimatedCost: numeric("estimated_cost", { precision: 12, scale: 6 }),
		billedCost: numeric("billed_cost", { precision: 12, scale: 6 }),
		durationMs: integer("duration_ms"),
		success: boolean("success").notNull(),
		error: text("error"),
		createdAt: createdAt(),
	},
	(t) => [
		check("usage_record_billing_type_ck", oneOf("billing_type", billingTypes)),
		check(
			"usage_record_subscription_unbilled_ck",
			sql`${t.billingType} <> 'subscription' or ${t.billedCost} is null`,
		),
		index("usage_record_created_idx").on(t.createdAt),
	],
);

export const appendOnlyTables = ["run_event", "audit_event"] as const;
