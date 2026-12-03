import type { ToolApprovalStatus } from "@factory/contracts";
import { describe, expect, it } from "vitest";
import { createApprovalGate } from "./approval-gate.ts";

const id = "0b9a3c1e-6f0e-4c53-9a43-5b0c2d6a1f11";
const status = (s: string, decisionReason: string | null = null): ToolApprovalStatus => ({
	approvalId: id,
	status: s,
	decisionReason,
});

function gate(
	answers: ToolApprovalStatus[],
	overrides: { fail?: boolean; timeoutMs?: number } = {},
) {
	const asked: unknown[] = [];
	const queue = [...answers];
	const canUse = createApprovalGate({
		stepRunId: "step-1",
		pollMs: 1,
		timeoutMs: overrides.timeoutMs,
		sleep: async () => {},
		api: {
			requestApproval: async (_step, request) => {
				if (overrides.fail) throw new Error("api down");
				asked.push(request);
				return status("pending");
			},
			getApproval: async () => queue.shift() ?? status("pending"),
		},
	});
	const call = () =>
		canUse("WebFetch", { url: "https://example.com" }, {
			signal: new AbortController().signal,
		} as never);
	return { call, asked };
}

describe("createApprovalGate", () => {
	it("asks the operator and allows once approved, keeping the input", async () => {
		const { call, asked } = gate([status("pending"), status("approved")]);
		expect(await call()).toEqual({
			behavior: "allow",
			updatedInput: { url: "https://example.com" },
		});
		expect(asked).toMatchObject([{ tool: "WebFetch", risk: "medium" }]);
	});

	it.each(["rejected", "expired", "cancelled", "changes_requested"])(
		"denies when %s",
		async (s) => {
			const result = await gate([status(s, "no")]).call();
			expect(result?.behavior).toBe("deny");
		},
	);

	it("denies when the API cannot be reached", async () => {
		expect((await gate([], { fail: true }).call())?.behavior).toBe("deny");
	});

	it("denies when nobody answers in time", async () => {
		expect((await gate([], { timeoutMs: 0 }).call())?.behavior).toBe("deny");
	});

	it("stops waiting when the session is aborted", async () => {
		const controller = new AbortController();
		controller.abort();
		const canUse = createApprovalGate({
			stepRunId: "s",
			sleep: async () => {},
			api: {
				requestApproval: async () => status("pending"),
				getApproval: async () => status("pending"),
			},
		});
		expect((await canUse("Bash", {}, { signal: controller.signal } as never))?.behavior).toBe(
			"deny",
		);
	});
});
