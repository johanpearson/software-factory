import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { APP_ROLE } from "../src/migrate.ts";
import { appendOnlyTables } from "../src/schema.ts";
import { appRoleUrl, connect, ownerUrl, pgErrorCode } from "./helpers.ts";

const INSUFFICIENT_PRIVILEGE = "42501";

let owner: pg.Client;
let app: pg.Client;
let runId: string;

beforeAll(async () => {
	owner = await connect(ownerUrl());
	app = await connect(await appRoleUrl());
	const def = await app.query<{ id: string }>(
		"insert into workflow_definition (key, version, hash, definition) values ('test.append', 1, 'h', '{}') returning id",
	);
	const run = await app.query<{ id: string }>(
		"insert into workflow_run (definition_id) values ($1) returning id",
		[def.rows[0]?.id],
	);
	runId = run.rows[0]?.id ?? "";
	await app.query("insert into run_event (run_id, type) values ($1, 'run.created')", [runId]);
	await app.query(
		"insert into audit_event (actor_type, actor_id, action) values ('system', 'test', 'run.created')",
	);
});

afterAll(async () => {
	await app?.end();
	await owner?.end();
});

describe("app role privileges", () => {
	it("has exactly SELECT and INSERT on append-only tables, and full CRUD elsewhere", async () => {
		const { rows } = await owner.query<{ table_name: string; privileges: string[] }>(
			`select t.table_name,
				array(select p from unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE']) p
					where has_table_privilege($1, 'public.' || quote_ident(t.table_name), p)) as privileges
			from information_schema.tables t where t.table_schema = 'public'`,
			[APP_ROLE],
		);
		expect(rows.length).toBeGreaterThan(0);
		for (const { table_name, privileges } of rows) {
			const expected = (appendOnlyTables as readonly string[]).includes(table_name)
				? ["SELECT", "INSERT"]
				: ["SELECT", "INSERT", "UPDATE", "DELETE"];
			expect({ table_name, privileges }).toEqual({ table_name, privileges: expected });
		}
	});

	it("cannot create objects in the schema", async () => {
		expect(await pgErrorCode(app.query("create table sneaky (id int)"))).toBe(
			INSUFFICIENT_PRIVILEGE,
		);
	});

	it.each(appendOnlyTables)("can read and insert into %s", async (table) => {
		const { rows } = await app.query(`select count(*)::int as n from ${table}`);
		expect(rows[0]?.n).toBeGreaterThan(0);
	});

	it.each(appendOnlyTables)("cannot UPDATE, DELETE or TRUNCATE %s", async (table) => {
		const column = table === "run_event" ? "type" : "action";
		for (const statement of [
			`update ${table} set ${column} = 'tampered'`,
			`delete from ${table}`,
			`truncate ${table}`,
		]) {
			expect(await pgErrorCode(app.query(statement)), statement).toBe(INSUFFICIENT_PRIVILEGE);
		}
	});

	it.each(appendOnlyTables)(
		"blocks UPDATE, DELETE and TRUNCATE on %s for the owner too",
		async (table) => {
			const column = table === "run_event" ? "type" : "action";
			for (const statement of [
				`update ${table} set ${column} = 'tampered'`,
				`delete from ${table}`,
				`truncate ${table}`,
			]) {
				expect(await pgErrorCode(owner.query(statement)), statement).toBe(INSUFFICIENT_PRIVILEGE);
			}
		},
	);

	it("can update mutable state tables", async () => {
		const res = await app.query("update workflow_run set status = 'running' where id = $1", [
			runId,
		]);
		expect(res.rowCount).toBe(1);
	});
});
