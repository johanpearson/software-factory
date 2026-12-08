// Shared setup for the worker HTTP tests: an engine, an owner connection, the auth harness and
// the helpers that enrol a worker, queue a run and lease its job.
import { randomUUID } from "node:crypto";
import { JobLease, LeaseResponse } from "@factory/contracts";
import { WorkflowEngine } from "@factory/engine";
import pg from "pg";
import { afterAll, beforeAll, expect, inject } from "vitest";
import { type Harness, startHarness } from "./auth-harness.ts";

type Headers = Record<string, string>;

export const operator = { type: "operator", id: "operator" } as const;

export interface WorkerFixture {
	engine: WorkflowEngine;
	owner: pg.Client;
	h: Harness;
	operatorHeaders: Headers;
	enrol(name?: string): Promise<{ workerId: string; headers: Headers }>;
	queueRun(): Promise<string>;
	leaseOver(headers: Headers, runId: string): Promise<JobLease>;
}

async function enrolWorker(fx: WorkerFixture, name = "wsl") {
	const code = await fx.h.app.inject({
		method: "POST",
		url: "/workers/enrolment-codes",
		headers: fx.operatorHeaders,
	});
	expect(code.statusCode).toBe(201);
	const res = await fx.h.app.inject({
		method: "POST",
		url: "/worker/enrol",
		payload: { code: code.json().code, name },
	});
	expect(res.statusCode, res.body).toBe(201);
	const { workerId, token } = res.json() as { workerId: string; token: string };
	return { workerId, headers: { authorization: `Bearer ${token}` } };
}

async function queueRun(fx: WorkerFixture) {
	const key = `http.${randomUUID().slice(0, 8)}`;
	await fx.engine.runs.registerDefinition(
		{
			key,
			version: 1,
			start: "work",
			steps: {
				work: {
					type: "agent_task",
					role: "product_manager",
					instructions: "Do it.",
					next: [{ to: "$succeed" }],
				},
			},
		},
		operator,
	);
	return (await fx.engine.runs.start({ definitionKey: key }, operator)).runId;
}

async function leaseJob(lease: { fx: WorkerFixture; headers: Headers; runId: string }) {
	for (let i = 0; i < 100; i++) {
		const res = await lease.fx.h.app.inject({
			method: "POST",
			url: "/worker/lease",
			headers: lease.headers,
			payload: { waitSeconds: 1 },
		});
		expect(res.statusCode, res.body).toBe(200);
		const { job } = LeaseResponse.parse(res.json());
		if (job?.runId === lease.runId) return JobLease.parse(job);
	}
	throw new Error("no job leased");
}

/** Registers the suite's hooks; read the fields inside tests, not at module level. */
export function useWorkerFixture(): WorkerFixture {
	const fx = {} as WorkerFixture;

	beforeAll(async () => {
		fx.engine = new WorkflowEngine({
			connectionString: inject("appUrl"),
			pollingIntervalSeconds: 0.5,
		});
		await fx.engine.start();
		fx.owner = new pg.Client({ connectionString: inject("ownerUrl") });
		await fx.owner.connect();
		fx.h = await startHarness(inject("appUrl"), fx.engine);
		fx.operatorHeaders = (await fx.h.login()).headers;
	});

	afterAll(async () => {
		await fx.h?.close();
		await fx.engine?.stop();
		await fx.owner?.end();
	});

	fx.enrol = (name) => enrolWorker(fx, name);
	fx.queueRun = () => queueRun(fx);
	fx.leaseOver = (headers, runId) => leaseJob({ fx, headers, runId });

	return fx;
}
