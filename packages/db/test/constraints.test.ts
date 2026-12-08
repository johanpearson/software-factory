import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect, ownerUrl } from "./helpers.ts";
import { pgErrorCode } from "./pg-error-code.ts";

const CHECK_VIOLATION = "23514";
const UNIQUE_VIOLATION = "23505";

let db: pg.Client;
let stepRunId: string;
let workerId: string;

beforeAll(async () => {
	db = await connect(ownerUrl());
	const def = await db.query<{ id: string }>(
		"insert into workflow_definition (key, version, hash, definition) values ('test.constraints', 1, 'h', '{}') returning id",
	);
	const run = await db.query<{ id: string }>(
		"insert into workflow_run (definition_id) values ($1) returning id",
		[def.rows[0]?.id],
	);
	const step = await db.query<{ id: string }>(
		"insert into step_run (run_id, step_key) values ($1, 'draft') returning id",
		[run.rows[0]?.id],
	);
	stepRunId = step.rows[0]?.id ?? "";
	const w = await db.query<{ id: string }>(
		"insert into worker (name, token_hash) values ('wsl', 'hash-1') returning id",
	);
	workerId = w.rows[0]?.id ?? "";
});

afterAll(async () => {
	await db?.end();
});

const insertApproval = (fields: Record<string, unknown>) => {
	const row = {
		kind: "stage_gate",
		requested_action: "approve assessment",
		reason: "end of stage 1",
		risk: "medium",
		...fields,
	};
	const cols = Object.keys(row);
	return db.query(
		`insert into approval (${cols.join(", ")}) values (${cols.map((_, i) => `$${i + 1}`).join(", ")})`,
		Object.values(row),
	);
};

describe("approval constraints", () => {
	it("rejects a decision without approver and time", async () => {
		expect(await pgErrorCode(insertApproval({ status: "approved" }))).toBe(CHECK_VIOLATION);
	});

	it("accepts a recorded decision", async () => {
		await expect(
			insertApproval({ status: "approved", approver: "operator", decided_at: new Date() }),
		).resolves.toBeDefined();
	});

	it("rejects auto-approval of a high-risk request", async () => {
		expect(
			await pgErrorCode(
				insertApproval({
					kind: "production_deploy",
					risk: "high",
					status: "approved",
					approver: "system",
					decided_at: new Date(),
					auto_approval_rule: "docs-only",
				}),
			),
		).toBe(CHECK_VIOLATION);
	});

	it("rejects unknown kinds", async () => {
		expect(await pgErrorCode(insertApproval({ kind: "vibes" }))).toBe(CHECK_VIOLATION);
	});
});

describe("job lease constraints", () => {
	const lease = (jobId: string) =>
		db.query(
			"insert into job_lease (step_run_id, worker_id, job_id, expires_at) values ($1, $2, $3, now() + interval '1 minute') returning id",
			[stepRunId, workerId, jobId],
		);

	it("allows only one live lease per step run", async () => {
		const first = await lease("job-1");
		expect(await pgErrorCode(lease("job-2"))).toBe(UNIQUE_VIOLATION);
		await db.query("update job_lease set ended_at = now(), end_reason = 'expired' where id = $1", [
			first.rows[0]?.id,
		]);
		await expect(lease("job-2")).resolves.toBeDefined();
	});
});

const expectCheckViolation = async (statement: string) =>
	expect(await pgErrorCode(db.query(statement))).toBe(CHECK_VIOLATION);

describe("usage record constraints", () => {
	it("rejects a billed cost on a subscription session", async () => {
		await expectCheckViolation(
			"insert into usage_record (billing_type, provider, runtime_profile, success, billed_cost) values ('subscription', 'anthropic', 'claude-code/subscription', true, 1.5)",
		);
	});
});

describe("artefact constraints", () => {
	it("requires a full commit SHA", async () => {
		await expectCheckViolation(
			"insert into artefact (type, repo, path, commit_sha, content_hash) values ('prd', 'o/r', 'docs/prd.md', 'abc123', 'sha256:x')",
		);
	});
});
