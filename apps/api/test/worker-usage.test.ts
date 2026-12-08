// Worker HTTP protocol, part two: usage, pause and tool approvals, and the lease long-poll.
import { randomUUID } from "node:crypto";
import { LeaseResponse } from "@factory/contracts";
import { describe, expect, it } from "vitest";
import { useWorkerFixture } from "./worker-fixture.ts";

const fx = useWorkerFixture();

/** Leases a fresh job and completes it as paused until `resumeAt`. */
async function pauseWithReset(resumeAt: string) {
	const { headers } = await fx.enrol();
	const runId = await fx.queueRun();
	const job = await fx.leaseOver(headers, runId);
	const res = await fx.h.app.inject({
		method: "POST",
		url: `/worker/jobs/${job.stepRunId}/complete`,
		headers,
		payload: { status: "paused", reason: "Pro limit", resumeAt },
	});
	return { res, runId };
}

describe("usage, pause and tool approvals over HTTP", () => {
	const usage = {
		billingType: "subscription",
		provider: "anthropic",
		runtimeProfile: "claude-code/subscription",
		inputTokens: 1,
		outputTokens: 2,
		cacheReadTokens: 0,
		cacheWriteTokens: 0,
		estimatedCostUsd: 0.01,
		durationMs: 100,
		success: true,
	};

	it("records usage and rejects a malformed usage event", async () => {
		const { headers } = await fx.enrol();
		const job = await fx.leaseOver(headers, await fx.queueRun());
		const url = `/worker/jobs/${job.stepRunId}/events`;
		const bad = await fx.h.app.inject({
			method: "POST",
			url,
			headers,
			payload: { events: [{ kind: "usage", data: { inputTokens: 5 } }] },
		});
		expect(bad.statusCode).toBe(400);
		const ok = await fx.h.app.inject({
			method: "POST",
			url,
			headers,
			payload: { events: [{ kind: "usage", data: usage }] },
		});
		expect(ok.statusCode, ok.body).toBe(204);
		const { rows } = await fx.owner.query(
			"select billing_type, billed_cost from usage_record where step_run_id = $1",
			[job.stepRunId],
		);
		expect(rows).toEqual([{ billing_type: "subscription", billed_cost: null }]);
	});

	it("pauses a job instead of failing it", async () => {
		const { headers } = await fx.enrol();
		const runId = await fx.queueRun();
		const job = await fx.leaseOver(headers, runId);
		const res = await fx.h.app.inject({
			method: "POST",
			url: `/worker/jobs/${job.stepRunId}/complete`,
			headers,
			payload: {
				status: "paused",
				reason: "Pro limit",
				resumeAt: new Date(Date.now() + 3600_000).toISOString(),
			},
		});
		expect(res.json()).toEqual({ applied: true });
		const { rows } = await fx.owner.query(
			"select status from step_run where run_id = $1 order by attempt",
			[runId],
		);
		expect(rows.map((r) => r.status)).toEqual(["paused", "queued"]);
	});

	it("clamps a reset time years away to a week, over HTTP", async () => {
		const { res, runId } = await pauseWithReset("9999-12-31T23:59:59.000Z");
		expect(res.json()).toEqual({ applied: true });
		const { rows } = await fx.owner.query(
			`select j.start_after from step_run s join pgboss.job j on j.id = s.id
			  where s.run_id = $1 and s.attempt = 2`,
			[runId],
		);
		const days = (new Date(rows[0].start_after).getTime() - Date.now()) / 86_400_000;
		expect(days).toBeGreaterThan(6.9);
		expect(days).toBeLessThan(7.1);
	});

	it("refuses a malformed reset time with a 400 and leaves the job leased", async () => {
		const { res, runId } = await pauseWithReset("next Tuesday");
		expect(res.statusCode).toBe(400);
		const { rows } = await fx.owner.query("select status from step_run where run_id = $1", [runId]);
		expect(rows).toEqual([{ status: "running" }]);
	});

	it("lets a worker ask for a tool and read the operator's answer, but not decide it", async () => {
		const { headers } = await fx.enrol();
		const job = await fx.leaseOver(headers, await fx.queueRun());
		const asked = await fx.h.app.inject({
			method: "POST",
			url: `/worker/jobs/${job.stepRunId}/approvals`,
			headers,
			payload: { tool: "WebFetch", summary: "fetch https://example.com" },
		});
		expect(asked.statusCode, asked.body).toBe(201);
		const { approvalId } = asked.json() as { approvalId: string };

		const selfApprove = await fx.h.app.inject({
			method: "POST",
			url: `/approvals/${approvalId}/decision`,
			headers,
			payload: { decision: "approved", reason: "me" },
		});
		expect(selfApprove.statusCode).toBe(403);

		const decided = await fx.h.app.inject({
			method: "POST",
			url: `/approvals/${approvalId}/decision`,
			headers: fx.operatorHeaders,
			payload: { decision: "rejected", reason: "not needed" },
		});
		expect(decided.statusCode, decided.body).toBe(200);

		const status = await fx.h.app.inject({
			method: "GET",
			url: `/worker/jobs/${job.stepRunId}/approvals/${approvalId}`,
			headers,
		});
		expect(status.json()).toEqual({ approvalId, status: "rejected", decisionReason: "not needed" });
	});

	it("rejects an operator session on the tool-approval routes", async () => {
		const res = await fx.h.app.inject({
			method: "POST",
			url: `/worker/jobs/${randomUUID()}/approvals`,
			headers: fx.operatorHeaders,
			payload: { tool: "WebFetch", summary: "x" },
		});
		expect(res.statusCode).toBe(403);
	});
});

describe("lease long-poll over a real socket", () => {
	// app.inject never emits a request "close" the way a real connection does, so the
	// in-process tests above cannot see a premature return.
	it("holds an empty lease request until the wait ends instead of returning at once", async () => {
		const { headers } = await fx.enrol("socket");
		// Other tests may leave queued jobs; drain them so this lease finds nothing.
		for (let i = 0; i < 100; i++) {
			const drain = await fx.h.app.inject({
				method: "POST",
				url: "/worker/lease",
				headers,
				payload: { waitSeconds: 0 },
			});
			if (!LeaseResponse.parse(drain.json()).job) break;
		}
		const address = await fx.h.app.listen({ port: 0, host: "127.0.0.1" });
		const started = Date.now();
		const res = await fetch(`${address}/worker/lease`, {
			method: "POST",
			headers: { ...headers, "content-type": "application/json" },
			body: JSON.stringify({ waitSeconds: 2 }),
		});
		expect(LeaseResponse.parse(await res.json()).job).toBeNull();
		expect(Date.now() - started).toBeGreaterThanOrEqual(1500);
	});
});
