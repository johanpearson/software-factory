import { readFileSync } from "node:fs";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect, ownerUrl } from "./helpers.ts";
import { pgErrorCode } from "./pg-error-code.ts";

let db: pg.Client;
let definitionId: string;

beforeAll(async () => {
	db = await connect(ownerUrl());
	const def = await db.query<{ id: string }>(
		"insert into workflow_definition (key, version, hash, definition) values ('test.rejected', 1, 'h', '{}') returning id",
	);
	definitionId = def.rows[0]?.id ?? "";
});

afterAll(async () => {
	await db?.end();
});

const insertRun = async (status: string, error: string | null) => {
	const { rows } = await db.query<{ id: string }>(
		"insert into workflow_run (definition_id, status, error) values ($1, $2, $3) returning id",
		[definitionId, status, error],
	);
	return rows[0]?.id ?? "";
};

const statusOf = async (id: string) =>
	(await db.query<{ status: string }>("select status from workflow_run where id = $1", [id]))
		.rows[0]?.status;

describe("run status rejected (#111)", () => {
	it("is accepted by the status check", async () => {
		expect(await statusOf(await insertRun("rejected", null))).toBe("rejected");
		expect(await pgErrorCode(insertRun("nonsense", null))).toBe("23514");
	});

	// The migration's data step runs once, before any test row exists, so run its statement again.
	it("relabels failed runs that ended on a rejection, and nothing else", async () => {
		const sql = readFileSync(
			new URL("../migrations/0008_run_status_rejected.sql", import.meta.url),
			"utf8",
		)
			.split("--> statement-breakpoint")
			.map((part) => part.replace(/^--.*$/gm, "").trim())
			.find((part) => part.startsWith("UPDATE"));
		expect(sql).toBeDefined();

		const rejected = await insertRun(
			"failed",
			'step "acceptance" ended the run with outcome "rejected"',
		);
		const blocked = await insertRun("failed", 'step "build" ended the run with outcome "blocked"');
		const crashed = await insertRun("failed", "lease expired");
		const cancelled = await insertRun("cancelled", null);

		await db.query(sql as string);

		expect(await statusOf(rejected)).toBe("rejected");
		expect(await statusOf(blocked)).toBe("failed");
		expect(await statusOf(crashed)).toBe("failed");
		expect(await statusOf(cancelled)).toBe("cancelled");
	});
});
