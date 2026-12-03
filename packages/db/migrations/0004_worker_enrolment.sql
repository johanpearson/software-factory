CREATE TABLE "worker_enrolment" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"worker_id" uuid,
	CONSTRAINT "worker_enrolment_used_ck" CHECK (("worker_enrolment"."used_at" is null) = ("worker_enrolment"."worker_id" is null))
);
--> statement-breakpoint
ALTER TABLE "worker_enrolment" ADD CONSTRAINT "worker_enrolment_worker_id_worker_id_fk" FOREIGN KEY ("worker_id") REFERENCES "public"."worker"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "worker_enrolment_code_hash_uq" ON "worker_enrolment" USING btree ("code_hash");