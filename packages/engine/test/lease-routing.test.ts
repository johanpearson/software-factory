// The API routes each agent step when it leases it (#203): the lease carries the profile and
// model, and the run log says which model the step was routed to.
import { createModelRouter, RoleRegistry } from "@factory/ai-gateway";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WorkflowEngine } from "../src/index.ts";
import { draftReviewDefinition, uniqueKey } from "./draft-review.ts";
import { appRoleUrl, operator } from "./helpers.ts";
import { ownerClient } from "./owner-client.ts";
import { waitFor } from "./wait-for.ts";

let engine: WorkflowEngine;
let db: pg.Client;
let workerId: string;

beforeAll(async () => {
	db = await ownerClient();
	engine = new WorkflowEngine({
		connectionString: appRoleUrl(),
		pollingIntervalSeconds: 0.5,
		leaseSweepSeconds: 0,
		router: createModelRouter({
			roles: new RoleRegistry(
				new Map([["product_manager", { profile: "author", model: "sonnet", prompt: "PM" }]]),
			),
		}),
	});
	await engine.start();
	const { code } = await engine.workers.createEnrolmentCode(operator);
	({ workerId } = await engine.workers.enrol({
		code,
		name: "routing",
		capabilities: { runtimeProfiles: [], tools: [] },
	}));
});

afterAll(async () => {
	await engine?.stop();
	await db?.end();
});

/** Starts a draft-review run whose draft step has the given changes, and leases that step. */
async function leasedDraft(draft: { role?: string; model?: string }) {
	const definition = draftReviewDefinition(uniqueKey("routing"));
	Object.assign(definition.steps.draft, draft);
	await engine.runs.registerDefinition(definition, operator);
	const { runId } = await engine.runs.start({ definitionKey: definition.key }, operator);
	const job = await waitFor(async () => {
		const leased = await engine.workers.leaseJob(workerId);
		return leased?.runId === runId ? leased : undefined;
	});
	const { rows } = await db.query(
		"select payload from run_event where run_id = $1 and type = 'step.leased'",
		[runId],
	);
	return { job, leasedEvent: rows[0]?.payload };
}

const subscription = (model: string) => ({ runtimeProfile: "claude-code/subscription", model });

describe("routing at lease time", () => {
	it.each([
		{ why: "the role's default model", draft: {}, execution: subscription("sonnet") },
		{ why: "the step's override", draft: { model: "opus" }, execution: subscription("opus") },
		{ why: "nothing for a role with no role file", draft: { role: "mystery" }, execution: null },
	])("puts $why on the lease and in the step.leased event", async ({ draft, execution }) => {
		const { job, leasedEvent } = await leasedDraft(draft);
		expect(job.execution).toEqual(execution);
		expect(leasedEvent).toMatchObject({ execution });
	});
});
