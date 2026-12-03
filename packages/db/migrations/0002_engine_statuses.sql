ALTER TABLE "approval" DROP CONSTRAINT "approval_status_ck";--> statement-breakpoint
ALTER TABLE "workflow_run" DROP CONSTRAINT "workflow_run_status_ck";--> statement-breakpoint
ALTER TABLE "approval" ADD CONSTRAINT "approval_status_ck" CHECK (status in ('pending', 'approved', 'rejected', 'changes_requested', 'invalidated', 'expired', 'cancelled'));--> statement-breakpoint
ALTER TABLE "workflow_run" ADD CONSTRAINT "workflow_run_status_ck" CHECK (status in ('pending', 'running', 'waiting_approval', 'cancelling', 'succeeded', 'failed', 'cancelled'));