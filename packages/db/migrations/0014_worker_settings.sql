CREATE TABLE "worker_settings" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"concurrency" integer DEFAULT 1 NOT NULL,
	"quiet_start" text,
	"quiet_end" text,
	"quiet_time_zone" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "worker_settings_single_row_ck" CHECK ("worker_settings"."id"),
	CONSTRAINT "worker_settings_concurrency_ck" CHECK ("worker_settings"."concurrency" >= 1),
	CONSTRAINT "worker_settings_quiet_ck" CHECK (("worker_settings"."quiet_start" is null) = ("worker_settings"."quiet_end" is null) and ("worker_settings"."quiet_start" is null) = ("worker_settings"."quiet_time_zone" is null))
);
--> statement-breakpoint
-- The single settings row; leasing locks it, so it must exist before any job is leased.
INSERT INTO "worker_settings" ("id") VALUES (true);
