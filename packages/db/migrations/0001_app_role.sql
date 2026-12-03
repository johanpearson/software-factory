-- The API connects as factory_app, never as the owner that runs migrations.
-- factory_app is NOLOGIN here; `pnpm db:migrate` enables login with a password from the
-- environment, so no credential lives in a migration.
DO $$
BEGIN
	IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'factory_app') THEN
		CREATE ROLE factory_app NOLOGIN;
	END IF;
END
$$;
--> statement-breakpoint
DO $$
BEGIN
	EXECUTE format('GRANT CONNECT ON DATABASE %I TO factory_app', current_database());
END
$$;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO factory_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO factory_app;
--> statement-breakpoint
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO factory_app;
--> statement-breakpoint
-- Tables created by later migrations get the same CRUD grants. Append-only tables must
-- revoke UPDATE and DELETE explicitly; the privileges test fails if one is missed.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO factory_app;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO factory_app;
--> statement-breakpoint
-- Append-only (domain model invariant 3).
REVOKE UPDATE, DELETE, TRUNCATE ON run_event, audit_event FROM factory_app;
--> statement-breakpoint
-- Defence in depth: the owner role cannot rewrite history by accident either. Changing
-- this needs a deliberate migration that drops the triggers.
CREATE FUNCTION reject_append_only_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	RAISE EXCEPTION '% is append-only; % is not allowed', TG_TABLE_NAME, TG_OP
		USING ERRCODE = 'insufficient_privilege';
END
$$;
--> statement-breakpoint
CREATE TRIGGER run_event_append_only BEFORE UPDATE OR DELETE ON run_event
	FOR EACH ROW EXECUTE FUNCTION reject_append_only_change();
--> statement-breakpoint
CREATE TRIGGER run_event_no_truncate BEFORE TRUNCATE ON run_event
	FOR EACH STATEMENT EXECUTE FUNCTION reject_append_only_change();
--> statement-breakpoint
CREATE TRIGGER audit_event_append_only BEFORE UPDATE OR DELETE ON audit_event
	FOR EACH ROW EXECUTE FUNCTION reject_append_only_change();
--> statement-breakpoint
CREATE TRIGGER audit_event_no_truncate BEFORE TRUNCATE ON audit_event
	FOR EACH STATEMENT EXECUTE FUNCTION reject_append_only_change();
