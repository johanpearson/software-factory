import { describe, expect, it } from "vitest";
import { parseDefinition } from "../src/definition.ts";
import { type CurrentStep, decide, InvalidEventError, type RunState } from "../src/reducer.ts";

type CurrentStepInput = Pick<CurrentStep, "stepKey" | "status"> & Partial<CurrentStep>;

const def = parseDefinition({
	key: "test.reducer",
	version: 1,
	start: "build",
	steps: {
		build: {
			type: "agent_task",
			role: "developer",
			instructions: "Build it.",
			outcomes: ["done", "blocked"],
			retry: { max: 2, backoffSeconds: 10 },
			next: [{ when: { outcome: "blocked" }, to: "$fail" }, { to: "gate" }],
		},
		gate: {
			type: "approval",
			kind: "stage_gate",
			risk: "low",
			requestedAction: "Approve",
			reason: "Gate",
			next: [
				{ when: { outcome: "approved" }, to: "$succeed" },
				{ when: { outcome: "changes_requested" }, to: "build" },
				{ to: "$reject" },
			],
		},
	},
});

const at = (status: RunState["status"], current: CurrentStepInput | null = null): RunState => ({
	status,
	current: current && { id: "s1", attempt: 1, priorFailures: 0, ...current },
	branches: [],
});

describe("decide", () => {
	it("enters the start step", () => {
		expect(decide(def, at("pending"), { type: "start" })).toEqual({
			kind: "apply",
			next: { kind: "enter", stepKey: "build", delaySeconds: 0, retry: false },
		});
	});

	it("follows the first matching transition", () => {
		const running = at("running", { stepKey: "build", status: "queued" });
		const blocked = { type: "step_completed", stepRunId: "s1", outcome: "blocked" } as const;
		const done = { type: "step_completed", stepRunId: "s1", outcome: "done" } as const;
		expect(decide(def, running, blocked)).toMatchObject({
			next: { kind: "end", status: "failed" },
		});
		expect(decide(def, running, done)).toMatchObject({
			closeStep: { status: "succeeded" },
			next: { kind: "enter", stepKey: "gate" },
		});
	});

	it("routes approval decisions, including rework", () => {
		const waiting = at("waiting_approval", { stepKey: "gate", status: "waiting_approval" });
		const outcome = (o: string) =>
			decide(def, waiting, { type: "step_completed", stepRunId: "s1", outcome: o });
		expect(outcome("approved")).toMatchObject({ next: { kind: "end", status: "succeeded" } });
		expect(outcome("changes_requested")).toMatchObject({
			next: { kind: "enter", stepKey: "build" },
		});
		// A "no" from the operator is a normal outcome, not a failure.
		expect(outcome("rejected")).toMatchObject({
			next: { kind: "end", status: "rejected", error: expect.stringContaining("rejected") },
		});
	});

	it("refuses outcomes the step does not declare", () => {
		const running = at("running", { stepKey: "build", status: "running" });
		expect(() =>
			decide(def, running, { type: "step_completed", stepRunId: "s1", outcome: "approved" }),
		).toThrow(InvalidEventError);
	});

	it("retries with exponential backoff, then fails the run", () => {
		const failed = (priorFailures: number) =>
			decide(def, at("running", { stepKey: "build", status: "running", priorFailures }), {
				type: "step_failed",
				stepRunId: "s1",
				error: "boom",
				retryable: true,
			});
		expect(failed(0)).toMatchObject({
			next: { kind: "enter", stepKey: "build", delaySeconds: 10, retry: true },
		});
		expect(failed(1)).toMatchObject({ next: { kind: "enter", delaySeconds: 20 } });
		expect(failed(2)).toMatchObject({
			closeStep: { status: "failed" },
			next: { kind: "end", status: "failed", error: expect.stringContaining("after 3 attempt(s)") },
		});
	});

	it("does not retry non-retryable failures", () => {
		const running = at("running", { stepKey: "build", status: "running" });
		expect(
			decide(def, running, {
				type: "step_failed",
				stepRunId: "s1",
				error: "bad input",
				retryable: false,
			}),
		).toMatchObject({ next: { kind: "end", status: "failed" } });
	});

	it("treats a passed deadline as a retryable failure", () => {
		const running = at("running", { stepKey: "build", status: "running" });
		expect(decide(def, running, { type: "deadline_reached", stepRunId: "s1" })).toMatchObject({
			closeStep: { status: "failed", error: expect.stringContaining("deadline") },
			next: { kind: "enter", retry: true },
		});
	});

	it("ignores events for anything but the live step", () => {
		const running = at("running", { stepKey: "build", status: "running" });
		const stale = { type: "step_completed", stepRunId: "old", outcome: "done" } as const;
		expect(decide(def, running, stale)).toMatchObject({ kind: "ignore" });
		const closed = at("running", { stepKey: "build", status: "succeeded" });
		expect(decide(def, closed, { ...stale, stepRunId: "s1" })).toMatchObject({ kind: "ignore" });
		expect(decide(def, at("succeeded"), { type: "cancel_requested", reason: "x" })).toMatchObject({
			kind: "ignore",
		});
	});

	describe("cancel", () => {
		const cancel = { type: "cancel_requested", reason: "operator" } as const;

		it("cancels at once when no worker holds the step", () => {
			for (const status of ["queued", "waiting_approval"] as const) {
				expect(decide(def, at("running", { stepKey: "build", status }), cancel)).toMatchObject({
					closeStep: { status: "cancelled" },
					next: { kind: "end", status: "cancelled" },
				});
			}
		});

		it("waits for the worker when it holds the step", () => {
			const running = at("running", { stepKey: "build", status: "running" });
			expect(decide(def, running, cancel)).toEqual({ kind: "apply", next: { kind: "cancelling" } });
			const cancelling = at("cancelling", { stepKey: "build", status: "running" });
			expect(decide(def, cancelling, cancel)).toMatchObject({ kind: "ignore" });
			for (const event of [
				{ type: "cancel_acknowledged", stepRunId: "s1" },
				{ type: "deadline_reached", stepRunId: "s1" },
				{ type: "step_completed", stepRunId: "s1", outcome: "done" },
				{ type: "step_failed", stepRunId: "s1", error: "aborted", retryable: true },
			] as const) {
				expect(decide(def, cancelling, event)).toMatchObject({
					next: { kind: "end", status: "cancelled" },
				});
			}
		});

		it("ignores a cancel acknowledgement nobody asked for", () => {
			const running = at("running", { stepKey: "build", status: "running" });
			expect(decide(def, running, { type: "cancel_acknowledged", stepRunId: "s1" })).toMatchObject({
				kind: "ignore",
			});
		});
	});

	describe("step_paused", () => {
		const paused = {
			type: "step_paused",
			stepRunId: "s1",
			reason: "limit",
			delaySeconds: 600,
		} as const;

		it("closes the attempt as paused and queues a new one after the delay", () => {
			expect(decide(def, at("running", { stepKey: "build", status: "running" }), paused)).toEqual({
				kind: "apply",
				closeStep: { status: "paused", error: "limit" },
				next: { kind: "enter", stepKey: "build", delaySeconds: 600, retry: true },
			});
		});

		it("cancels a run that was already being cancelled", () => {
			expect(
				decide(def, at("cancelling", { stepKey: "build", status: "running" }), paused),
			).toMatchObject({
				closeStep: { status: "cancelled" },
				next: { kind: "end", status: "cancelled" },
			});
		});

		it("ignores a pause for a step that is not current", () => {
			expect(
				decide(def, at("running", { stepKey: "build", status: "running" }), {
					...paused,
					stepRunId: "other",
				}),
			).toMatchObject({ kind: "ignore" });
		});

		it("ignores a pause on an approval step", () => {
			expect(
				decide(
					def,
					at("waiting_approval", { stepKey: "gate", status: "waiting_approval" }),
					paused,
				),
			).toMatchObject({ kind: "ignore" });
		});
	});
});

describe("decide on a parallel step", () => {
	const fan = parseDefinition({
		key: "test.parallel",
		version: 1,
		start: "fan",
		steps: {
			fan: { type: "parallel", branches: ["a", "b"], next: [{ to: "$succeed" }] },
			a: {
				type: "agent_task",
				role: "r",
				instructions: "i",
				retry: { max: 1, backoffSeconds: 5 },
				next: [{ to: "$join" }],
			},
			b: {
				type: "agent_task",
				role: "r",
				instructions: "i",
				retry: { max: 0, backoffSeconds: 5 },
				next: [{ to: "$join" }],
			},
		},
	});
	const owner = {
		id: "p",
		stepKey: "fan",
		attempt: 1,
		status: "running",
		priorFailures: 0,
	} as const;
	const branch = (b: Pick<CurrentStep, "id" | "stepKey" | "status">): CurrentStep => ({
		attempt: 1,
		priorFailures: 0,
		...b,
	});
	const state = (...branches: CurrentStep[]): RunState => ({
		status: "running",
		current: owner,
		branches,
	});

	it("starts the next branch when one succeeds, and joins after the last", () => {
		const done = { type: "step_completed", stepRunId: "a1", outcome: "done" } as const;
		expect(
			decide(fan, state(branch({ id: "a1", stepKey: "a", status: "running" })), done),
		).toMatchObject({
			closes: [{ status: "succeeded" }],
			next: { kind: "enter_branch", stepKey: "b" },
		});
		const joined = decide(
			fan,
			state(
				branch({ id: "a1", stepKey: "a", status: "succeeded" }),
				branch({ id: "b1", stepKey: "b", status: "running" }),
			),
			{
				type: "step_completed",
				stepRunId: "b1",
				outcome: "done",
			},
		);
		expect(joined).toMatchObject({ next: { kind: "end", status: "succeeded" } });
		expect(joined.kind === "apply" && joined.closes?.map((c) => [c.step.id, c.status])).toEqual([
			["b1", "succeeded"],
			["p", "succeeded"],
		]);
	});

	it("retries a branch in place and fails the step when its retries are spent", () => {
		const failed = { type: "step_failed", stepRunId: "a1", error: "x", retryable: true } as const;
		expect(
			decide(fan, state(branch({ id: "a1", stepKey: "a", status: "running" })), failed),
		).toMatchObject({
			next: { kind: "enter_branch", stepKey: "a", delaySeconds: 5, retry: true },
		});
		const noRetries = decide(fan, state(branch({ id: "b1", stepKey: "b", status: "running" })), {
			...failed,
			stepRunId: "b1",
		});
		expect(noRetries).toMatchObject({ next: { kind: "end", status: "failed" } });
		expect(noRetries.kind === "apply" && noRetries.closes?.map((c) => c.status)).toEqual([
			"failed",
			"failed",
		]);
	});

	it("cancels every other active branch when one fails for good", () => {
		const decision = decide(
			fan,
			state(
				branch({ id: "a1", stepKey: "a", status: "queued" }),
				branch({ id: "b1", stepKey: "b", status: "running" }),
			),
			{
				type: "step_failed",
				stepRunId: "b1",
				error: "x",
				retryable: false,
			},
		);
		expect(decision.kind === "apply" && decision.closes?.map((c) => [c.step.id, c.status])).toEqual(
			[
				["b1", "failed"],
				["a1", "cancelled"],
				["p", "failed"],
			],
		);
	});

	it("ignores events for the parallel step run itself", () => {
		expect(
			decide(fan, state(), { type: "step_failed", stepRunId: "p", error: "x", retryable: true })
				.kind,
		).toBe("ignore");
	});
});
