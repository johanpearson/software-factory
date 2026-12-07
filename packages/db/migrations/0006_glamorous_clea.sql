CREATE TABLE "idea" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'captured' NOT NULL,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"source" text DEFAULT 'manual' NOT NULL,
	"verdict" text,
	"score" integer,
	"assessment_run_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "idea_status_ck" CHECK (status in ('captured', 'assessing', 'accepted', 'rejected')),
	CONSTRAINT "idea_score_ck" CHECK ("idea"."score" is null or "idea"."score" between 0 and 100)
);
--> statement-breakpoint
ALTER TABLE "idea" ADD CONSTRAINT "idea_assessment_run_id_workflow_run_id_fk" FOREIGN KEY ("assessment_run_id") REFERENCES "public"."workflow_run"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idea_status_idx" ON "idea" USING btree ("status");