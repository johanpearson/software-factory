ALTER TABLE "workflow_run" DROP CONSTRAINT "workflow_run_status_ck";--> statement-breakpoint
ALTER TABLE "workflow_run" ADD CONSTRAINT "workflow_run_status_ck" CHECK (status in ('pending', 'running', 'waiting_approval', 'cancelling', 'succeeded', 'failed', 'rejected', 'cancelled'));--> statement-breakpoint
-- Runs the operator rejected before this status existed were stored as failed (#111). Their
-- error text names the outcome; run_event history keeps the original run.failed event.
UPDATE "workflow_run" SET "status" = 'rejected' WHERE "status" = 'failed' AND "error" LIKE '% ended the run with outcome "rejected"';
