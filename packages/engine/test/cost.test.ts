import { CostReport, type PeriodCost, ProductId } from "@factory/contracts";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { monthPeriods, weekPeriods } from "../src/cost.ts";
import { NotFoundError, WorkflowEngine } from "../src/index.ts";
import { draftReviewDefinition, uniqueKey } from "./draft-review.ts";
import { appRoleUrl, operator } from "./helpers.ts";
import { ownerClient } from "./owner-client.ts";

// A Thursday. The engine reads periods from this clock; usage rows get explicit timestamps.
const NOW = new Date("2026-12-10T12:00:00Z");

let engine: WorkflowEngine;
let owner: pg.Client;

beforeAll(async () => {
	engine = new WorkflowEngine({
		connectionString: appRoleUrl(),
		pollingIntervalSeconds: 0.5,
		now: () => NOW,
	});
	await engine.start();
	owner = await ownerClient();
	// Any definition will do: only the runs' contexts and keys matter here.
	for (const key of ["opportunity.assess", "product.define"]) {
		await engine.runs.registerDefinition(draftReviewDefinition(key), operator);
	}
});

afterAll(async () => {
	await engine?.stop();
	await owner?.end();
});

interface Session {
	runId: string | null;
	role: string;
	at: string;
	costUsd: number;
}

async function recordSession(s: Session) {
	await owner.query(
		`insert into usage_record (run_id, role, created_at, estimated_cost, input_tokens, output_tokens,
		   billing_type, provider, runtime_profile, success)
		 values ($1, $2, $3, $4, 100, 10, 'subscription', 'anthropic', 'claude-code/subscription', true)`,
		[s.runId, s.role, s.at, s.costUsd],
	);
}

/** A product promoted from an accepted idea; `assess` starts an assessment run first. */
async function promotedProduct(name: string, assess: boolean) {
	const idea = await engine.ideas.create(
		{ title: name, description: "", tags: [], source: "manual" },
		operator,
	);
	const assessment = assess ? await engine.ideas.startAssessment(idea.id, operator) : null;
	await owner.query("update idea set status = 'accepted' where id = $1", [idea.id]);
	const product = await engine.products.promote(
		{ ideaId: idea.id, input: { name }, repo: "operator/incubator" },
		operator,
	);
	return { product, assessmentRunId: assessment?.runId ?? null };
}

const cell = (rows: PeriodCost[], period: string, key: string | null) =>
	rows.find((r) => r.period === period && r.key === key);

describe("cost periods", () => {
	it.each([
		["a Thursday", "2026-12-10T12:00:00Z", "2026-12-07"],
		["a Sunday just before midnight", "2026-12-13T23:59:59Z", "2026-12-07"],
		["a Monday at midnight", "2026-12-14T00:00:00Z", "2026-12-14"],
	])("ends the weeks on the Monday on or before %s", (_, now, monday) => {
		const weeks = weekPeriods(new Date(now));
		expect(weeks.starts).toHaveLength(8);
		expect(weeks.starts.at(-1)).toBe(monday);
		expect(weeks.from.toISOString().slice(0, 10)).toBe(weeks.starts[0]);
		expect(weeks.to.getTime() - new Date(monday).getTime()).toBe(7 * 24 * 3600_000);
	});

	it("covers six calendar months across a year boundary", () => {
		const months = monthPeriods(new Date("2027-02-28T23:00:00Z"));
		expect(months.starts).toEqual([
			"2026-09-01",
			"2026-10-01",
			"2026-11-01",
			"2026-12-01",
			"2027-01-01",
			"2027-02-01",
		]);
		expect(months.to.toISOString()).toBe("2027-03-01T00:00:00.000Z");
	});
});

describe("a defined product's cost", () => {
	// Unique roles keep these tests apart from usage that other test files record.
	const role = uniqueKey("role");
	let productId: ProductId;
	let report: CostReport;

	beforeAll(async () => {
		const { product, assessmentRunId } = await promotedProduct("Cost me", true);
		const { runId: defineRunId } = await engine.products.define(product.id, operator);
		productId = product.id;
		const sessions: Session[] = [
			{ runId: assessmentRunId, role, at: "2026-11-03T10:00:00Z", costUsd: 0.5 },
			{ runId: defineRunId, role, at: "2026-12-08T10:00:00Z", costUsd: 0.25 },
			{ runId: defineRunId, role, at: "2026-12-09T10:00:00Z", costUsd: 0.25 },
			// Before the six months: in the product's total, not in the report.
			{ runId: defineRunId, role, at: "2026-06-15T10:00:00Z", costUsd: 1 },
		];
		for (const s of sessions) await recordSession(s);
		report = CostReport.parse(await engine.usage.cost());
	});

	it("reports the six months and eight weeks up to the engine's clock", () => {
		expect(report.months).toEqual([
			"2026-07-01",
			"2026-08-01",
			"2026-09-01",
			"2026-10-01",
			"2026-11-01",
			"2026-12-01",
		]);
		expect(report.weeks).toHaveLength(8);
		expect(report.weeks.at(-1)).toBe("2026-12-07");
	});

	it("attributes its assessment and define runs to it, by month", () => {
		const rows = report.byProductMonth;
		expect(cell(rows, "2026-11-01", productId)).toMatchObject({
			name: "Cost me",
			sessions: 1,
			notionalCostUsd: 0.5,
		});
		expect(cell(rows, "2026-12-01", productId)).toMatchObject({ sessions: 2, inputTokens: 200 });
		expect(rows.filter((r) => r.key === productId)).toHaveLength(2);
	});

	it("groups its sessions by role and by workflow, per week", () => {
		expect(cell(report.byRoleWeek, "2026-11-02", role)?.notionalCostUsd).toBe(0.5);
		expect(cell(report.byRoleWeek, "2026-12-07", role)?.sessions).toBe(2);
		const define = cell(report.byWorkflowWeek, "2026-12-07", "product.define");
		expect(define?.sessions).toBeGreaterThan(1);
	});

	it("totals every session on the product page, older months included", async () => {
		expect(await engine.products.usage(productId)).toMatchObject({
			sessions: 4,
			notionalCostUsd: 2,
		});
	});
});

describe("cost report", () => {
	it("keeps sessions without a run under a null product", async () => {
		const role = uniqueKey("role");
		await recordSession({ runId: null, role, at: "2026-12-02T10:00:00Z", costUsd: 0.125 });
		const report = await engine.usage.cost();
		expect(cell(report.byProductMonth, "2026-12-01", null)?.sessions).toBeGreaterThanOrEqual(1);
		expect(cell(report.byRoleWeek, "2026-11-30", role)?.notionalCostUsd).toBe(0.125);
	});

	it("totals nothing for a product without runs, and refuses an unknown product", async () => {
		const { product } = await promotedProduct("Unused", false);
		expect(await engine.products.usage(product.id)).toMatchObject({
			sessions: 0,
			notionalCostUsd: 0,
		});
		await expect(
			engine.products.usage(ProductId.parse("00000000-0000-4000-8000-000000000000")),
		).rejects.toBeInstanceOf(NotFoundError);
	});
});
