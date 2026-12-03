CREATE TABLE "approval" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"requested_action" text NOT NULL,
	"reason" text NOT NULL,
	"context" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"diff_summary" text,
	"risk" text NOT NULL,
	"risk_notes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"run_id" uuid,
	"step_run_id" uuid,
	"decision_reason" text,
	"approver" text,
	"auto_approval_rule" text,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	CONSTRAINT "approval_kind_ck" CHECK (kind in ('stage_gate', 'merge', 'capability_trust', 'sensitive_permission', 'destructive_operation', 'budget_exceed', 'infrastructure_change', 'production_deploy')),
	CONSTRAINT "approval_status_ck" CHECK (status in ('pending', 'approved', 'rejected', 'changes_requested', 'invalidated', 'expired')),
	CONSTRAINT "approval_risk_ck" CHECK (risk in ('low', 'medium', 'high')),
	CONSTRAINT "approval_decided_ck" CHECK (("approval"."status" in ('approved', 'rejected', 'changes_requested')) = ("approval"."decided_at" is not null and "approval"."approver" is not null)),
	CONSTRAINT "approval_no_auto_high_risk_ck" CHECK ("approval"."auto_approval_rule" is null or "approval"."risk" <> 'high')
);
--> statement-breakpoint
CREATE TABLE "approval_artefact" (
	"approval_id" uuid NOT NULL,
	"artefact_id" uuid NOT NULL,
	CONSTRAINT "approval_artefact_approval_id_artefact_id_pk" PRIMARY KEY("approval_id","artefact_id")
);
--> statement-breakpoint
CREATE TABLE "artefact" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"type" text NOT NULL,
	"repo" text NOT NULL,
	"path" text NOT NULL,
	"commit_sha" text NOT NULL,
	"content_hash" text NOT NULL,
	"title" text,
	"run_id" uuid,
	"step_run_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "artefact_commit_sha_ck" CHECK ("artefact"."commit_sha" ~ '^[0-9a-f]{40}([0-9a-f]{24})?$')
);
--> statement-breakpoint
CREATE TABLE "audit_event" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "audit_event_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" text NOT NULL,
	"action" text NOT NULL,
	"subject_type" text,
	"subject_id" text,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"request_id" text,
	CONSTRAINT "audit_event_actor_type_ck" CHECK (actor_type in ('operator', 'worker', 'system'))
);
--> statement-breakpoint
CREATE TABLE "job_lease" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"step_run_id" uuid NOT NULL,
	"worker_id" uuid NOT NULL,
	"job_id" text NOT NULL,
	"leased_at" timestamp with time zone DEFAULT now() NOT NULL,
	"heartbeat_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"end_reason" text,
	CONSTRAINT "job_lease_end_reason_ck" CHECK ("job_lease"."end_reason" is null or end_reason in ('completed', 'failed', 'expired', 'cancelled', 'revoked')),
	CONSTRAINT "job_lease_ended_ck" CHECK (("job_lease"."ended_at" is null) = ("job_lease"."end_reason" is null))
);
--> statement-breakpoint
CREATE TABLE "run_event" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "run_event_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"run_id" uuid NOT NULL,
	"step_run_id" uuid,
	"type" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "step_run" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"step_key" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempt" integer DEFAULT 1 NOT NULL,
	"deadline" timestamp with time zone,
	"input" jsonb,
	"output" jsonb,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	CONSTRAINT "step_run_status_ck" CHECK (status in ('pending', 'queued', 'running', 'waiting_approval', 'succeeded', 'failed', 'cancelled')),
	CONSTRAINT "step_run_attempt_ck" CHECK ("step_run"."attempt" > 0)
);
--> statement-breakpoint
CREATE TABLE "usage_record" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid,
	"step_run_id" uuid,
	"worker_id" uuid,
	"billing_type" text NOT NULL,
	"provider" text NOT NULL,
	"model" text,
	"runtime_profile" text NOT NULL,
	"role" text,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"cache_read_tokens" integer DEFAULT 0 NOT NULL,
	"cache_write_tokens" integer DEFAULT 0 NOT NULL,
	"estimated_cost" numeric(12, 6),
	"billed_cost" numeric(12, 6),
	"duration_ms" integer,
	"success" boolean NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "usage_record_billing_type_ck" CHECK (billing_type in ('subscription', 'metered')),
	CONSTRAINT "usage_record_subscription_unbilled_ck" CHECK ("usage_record"."billing_type" <> 'subscription' or "usage_record"."billed_cost" is null)
);
--> statement-breakpoint
CREATE TABLE "worker" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"token_hash" text NOT NULL,
	"capabilities" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"enrolled_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_heartbeat_at" timestamp with time zone,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "workflow_definition" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" text NOT NULL,
	"version" integer NOT NULL,
	"hash" text NOT NULL,
	"definition" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workflow_definition_version_ck" CHECK ("workflow_definition"."version" > 0)
);
--> statement-breakpoint
CREATE TABLE "workflow_run" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"definition_id" uuid NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"current_step_key" text,
	"context" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	CONSTRAINT "workflow_run_status_ck" CHECK (status in ('pending', 'running', 'waiting_approval', 'succeeded', 'failed', 'cancelled'))
);
--> statement-breakpoint
ALTER TABLE "approval" ADD CONSTRAINT "approval_run_id_workflow_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."workflow_run"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval" ADD CONSTRAINT "approval_step_run_id_step_run_id_fk" FOREIGN KEY ("step_run_id") REFERENCES "public"."step_run"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_artefact" ADD CONSTRAINT "approval_artefact_approval_id_approval_id_fk" FOREIGN KEY ("approval_id") REFERENCES "public"."approval"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_artefact" ADD CONSTRAINT "approval_artefact_artefact_id_artefact_id_fk" FOREIGN KEY ("artefact_id") REFERENCES "public"."artefact"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artefact" ADD CONSTRAINT "artefact_run_id_workflow_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."workflow_run"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artefact" ADD CONSTRAINT "artefact_step_run_id_step_run_id_fk" FOREIGN KEY ("step_run_id") REFERENCES "public"."step_run"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_lease" ADD CONSTRAINT "job_lease_step_run_id_step_run_id_fk" FOREIGN KEY ("step_run_id") REFERENCES "public"."step_run"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_lease" ADD CONSTRAINT "job_lease_worker_id_worker_id_fk" FOREIGN KEY ("worker_id") REFERENCES "public"."worker"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_event" ADD CONSTRAINT "run_event_run_id_workflow_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."workflow_run"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_event" ADD CONSTRAINT "run_event_step_run_id_step_run_id_fk" FOREIGN KEY ("step_run_id") REFERENCES "public"."step_run"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "step_run" ADD CONSTRAINT "step_run_run_id_workflow_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."workflow_run"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_record" ADD CONSTRAINT "usage_record_run_id_workflow_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."workflow_run"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_record" ADD CONSTRAINT "usage_record_step_run_id_step_run_id_fk" FOREIGN KEY ("step_run_id") REFERENCES "public"."step_run"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_record" ADD CONSTRAINT "usage_record_worker_id_worker_id_fk" FOREIGN KEY ("worker_id") REFERENCES "public"."worker"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_run" ADD CONSTRAINT "workflow_run_definition_id_workflow_definition_id_fk" FOREIGN KEY ("definition_id") REFERENCES "public"."workflow_definition"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "approval_status_idx" ON "approval" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "artefact_repo_path_commit_uq" ON "artefact" USING btree ("repo","path","commit_sha");--> statement-breakpoint
CREATE INDEX "audit_event_subject_idx" ON "audit_event" USING btree ("subject_type","subject_id");--> statement-breakpoint
CREATE UNIQUE INDEX "job_lease_active_uq" ON "job_lease" USING btree ("step_run_id") WHERE "job_lease"."ended_at" is null;--> statement-breakpoint
CREATE INDEX "job_lease_expires_idx" ON "job_lease" USING btree ("expires_at") WHERE "job_lease"."ended_at" is null;--> statement-breakpoint
CREATE INDEX "run_event_run_idx" ON "run_event" USING btree ("run_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "step_run_run_step_attempt_uq" ON "step_run" USING btree ("run_id","step_key","attempt");--> statement-breakpoint
CREATE INDEX "usage_record_created_idx" ON "usage_record" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "worker_token_hash_uq" ON "worker" USING btree ("token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "workflow_definition_key_version_uq" ON "workflow_definition" USING btree ("key","version");--> statement-breakpoint
CREATE INDEX "workflow_run_status_idx" ON "workflow_run" USING btree ("status");