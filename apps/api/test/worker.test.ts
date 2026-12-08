// Worker HTTP protocol (issue #10): enrol, long-poll lease, heartbeat, events, complete,
// revoke, and who may call what.
import { LeaseResponse, WorkerView } from "@factory/contracts";
import { describe, expect, it } from "vitest";
import { useWorkerFixture } from "./worker-fixture.ts";

const fx = useWorkerFixture();

describe("who may call what", () => {
	it("rejects worker routes without a token", async () => {
		const res = await fx.h.app.inject({ method: "POST", url: "/worker/lease", payload: {} });
		expect(res.statusCode).toBe(401);
	});

	it("rejects an operator session on worker routes", async () => {
		const res = await fx.h.app.inject({
			method: "POST",
			url: "/worker/lease",
			headers: fx.operatorHeaders,
			payload: {},
		});
		expect(res.statusCode).toBe(403);
	});

	it("rejects a worker token on operator routes and cannot decide approvals", async () => {
		const { headers } = await fx.enrol();
		for (const [method, url] of [
			["GET", "/workers"],
			["POST", "/workers/enrolment-codes"],
		] as const) {
			const res = await fx.h.app.inject({ method, url, headers });
			expect(res.statusCode, url).toBe(403);
		}
		const created = await fx.h.app.inject({
			method: "POST",
			url: "/approvals",
			headers,
			payload: {
				kind: "sensitive_permission",
				risk: "high",
				requestedAction: "Fetch https://example.com",
				reason: "unlisted host",
			},
		});
		expect(created.statusCode).toBe(201);
		const decided = await fx.h.app.inject({
			method: "POST",
			url: `/approvals/${created.json().id}/decision`,
			headers,
			payload: { decision: "approved", reason: "self-approve" },
		});
		expect(decided.statusCode).toBe(403);
	});

	it("rejects a bad enrolment code without saying why", async () => {
		const res = await fx.h.app.inject({
			method: "POST",
			url: "/worker/enrol",
			payload: { code: "fwe_nope", name: "x" },
		});
		expect(res.statusCode).toBe(403);
		expect(res.json()).toEqual({ error: "invalid_enrolment_code" });
	});

	it("never returns the token or its hash from the worker list", async () => {
		const { workerId } = await fx.enrol("listed");
		const res = await fx.h.app.inject({
			method: "GET",
			url: "/workers",
			headers: fx.operatorHeaders,
		});
		const workers = WorkerView.array().parse(res.json().workers);
		expect(workers.find((w) => w.id === workerId)?.name).toBe("listed");
		expect(res.body).not.toMatch(/token/i);
	});
});

describe("job protocol over HTTP", () => {
	it("runs a job from lease to completion", async () => {
		const { headers, workerId } = await fx.enrol();
		const runId = await fx.queueRun();
		const job = await fx.leaseOver(headers, runId);

		const beat = await fx.h.app.inject({
			method: "POST",
			url: `/worker/jobs/${job.stepRunId}/heartbeat`,
			headers,
		});
		expect(beat.statusCode, beat.body).toBe(200);
		expect(beat.json().cancelRequested).toBe(false);

		const events = await fx.h.app.inject({
			method: "POST",
			url: `/worker/jobs/${job.stepRunId}/events`,
			headers,
			payload: { events: [{ kind: "agent_message", data: { text: "working" } }] },
		});
		expect(events.statusCode, events.body).toBe(204);

		const done = await fx.h.app.inject({
			method: "POST",
			url: `/worker/jobs/${job.stepRunId}/complete`,
			headers,
			payload: { status: "completed", outcome: "done" },
		});
		expect(done.json()).toEqual({ applied: true });

		const { rows } = await fx.owner.query<{ type: string }>(
			"select type from run_event where run_id = $1 order by id",
			[runId],
		);
		expect(rows.map((r) => r.type)).toEqual(
			expect.arrayContaining(["step.leased", "worker.agent_message", "run.succeeded"]),
		);
		const audit = await fx.owner.query(
			"select action from audit_event where actor_id = $1 and subject_id = $2",
			[workerId, job.stepRunId],
		);
		expect(audit.rows.map((r) => r.action)).toEqual(
			expect.arrayContaining(["job.leased", "step_run.step_completed"]),
		);
	});

	it("returns an empty lease when the wait ends with nothing queued", async () => {
		const { headers } = await fx.enrol();
		const res = await fx.h.app.inject({
			method: "POST",
			url: "/worker/lease",
			headers,
			payload: { waitSeconds: 0 },
		});
		// Other test files may have queued work; either answer must match the contract.
		expect(LeaseResponse.safeParse(res.json()).success).toBe(true);
	});

	it("answers 409 to a worker that does not hold the lease", async () => {
		const a = await fx.enrol("a");
		const b = await fx.enrol("b");
		const job = await fx.leaseOver(a.headers, await fx.queueRun());
		const res = await fx.h.app.inject({
			method: "POST",
			url: `/worker/jobs/${job.stepRunId}/heartbeat`,
			headers: b.headers,
		});
		expect(res.statusCode).toBe(409);
		expect(res.json().error).toBe("lease_lost");
	});

	it("rejects malformed events and results", async () => {
		const { headers } = await fx.enrol();
		const job = await fx.leaseOver(headers, await fx.queueRun());
		const badEvent = await fx.h.app.inject({
			method: "POST",
			url: `/worker/jobs/${job.stepRunId}/events`,
			headers,
			payload: { events: [{ kind: "rm_rf", data: {} }] },
		});
		expect(badEvent.statusCode).toBe(400);
		const badResult = await fx.h.app.inject({
			method: "POST",
			url: `/worker/jobs/${job.stepRunId}/complete`,
			headers,
			payload: { status: "maybe" },
		});
		expect(badResult.statusCode).toBe(400);
	});
});

/** The status of a lease request that does not wait for a job. */
async function leaseStatus(headers: Record<string, string>) {
	const res = await fx.h.app.inject({
		method: "POST",
		url: "/worker/lease",
		headers,
		payload: { waitSeconds: 0 },
	});
	return res.statusCode;
}

describe("revocation over HTTP", () => {
	it("makes the token stop working at once", async () => {
		const { headers, workerId } = await fx.enrol();
		expect(await leaseStatus(headers)).toBe(200);

		const revoked = await fx.h.app.inject({
			method: "POST",
			url: `/workers/${workerId}/revoke`,
			headers: fx.operatorHeaders,
		});
		expect(revoked.statusCode).toBe(204);

		expect(await leaseStatus(headers)).toBe(401);
	});
});
