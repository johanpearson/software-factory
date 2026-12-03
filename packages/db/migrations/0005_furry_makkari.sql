ALTER TABLE "job_lease" DROP CONSTRAINT "job_lease_end_reason_ck";--> statement-breakpoint
ALTER TABLE "step_run" DROP CONSTRAINT "step_run_status_ck";--> statement-breakpoint
ALTER TABLE "job_lease" ADD CONSTRAINT "job_lease_end_reason_ck" CHECK ("job_lease"."end_reason" is null or end_reason in ('completed', 'failed', 'expired', 'cancelled', 'revoked', 'paused'));--> statement-breakpoint
ALTER TABLE "step_run" ADD CONSTRAINT "step_run_status_ck" CHECK (status in ('pending', 'queued', 'running', 'waiting_approval', 'succeeded', 'failed', 'cancelled', 'paused'));