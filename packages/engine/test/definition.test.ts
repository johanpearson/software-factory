import { approvalKinds as contractApprovalKinds } from "@factory/contracts";
import { approvalKinds as dbApprovalKinds } from "@factory/db";
import { describe, expect, it } from "vitest";
import { hashDefinition, parseDefinition } from "../src/index.ts";
import { draftReviewDefinition } from "./draft-review.ts";

const issues = (input: unknown) => {
	try {
		parseDefinition(input);
		return [];
	} catch (error) {
		return (error as { issues: { message: string }[] }).issues.map((i) => i.message);
	}
};

describe("workflow definitions", () => {
	it("accepts a valid graph and applies step defaults", () => {
		const def = parseDefinition(draftReviewDefinition("test.valid"));
		expect(def.steps.draft).toMatchObject({ outcomes: ["done"], deadlineSeconds: 3600 });
	});

	it("leaves an approval step without bind as it was, so stored definitions keep their hash", () => {
		const def = parseDefinition(draftReviewDefinition("test.nobind"));
		expect("bind" in (def.steps.review ?? {})).toBe(false);
	});

	it("rejects unknown targets, unrouted outcomes, unreachable steps and a missing start", () => {
		expect(
			issues({
				key: "test.broken",
				version: 1,
				start: "nope",
				steps: {
					a: {
						type: "approval",
						kind: "stage_gate",
						risk: "low",
						requestedAction: "x",
						reason: "y",
						next: [
							{ when: { outcome: "approved" }, to: "ghost" },
							{ when: { outcome: "maybe" }, to: "$fail" },
						],
					},
				},
			}),
		).toEqual(
			expect.arrayContaining([
				'unknown step "nope"',
				'unknown step "ghost"',
				'step "a" never reports outcome "maybe"',
				'no transition for outcome "rejected"',
				'no transition for outcome "changes_requested"',
				"step is unreachable",
			]),
		);
	});

	it("rejects anything that is not plain data, such as code in a condition", () => {
		const def = draftReviewDefinition("test.code");
		const draft = {
			...def.steps.draft,
			next: [{ when: { expression: "process.exit()" }, to: "review" }],
		};
		expect(issues({ ...def, steps: { ...def.steps, draft } }).length).toBeGreaterThan(0);
	});

	it("hashes behaviour, not formatting", () => {
		const a = parseDefinition(draftReviewDefinition("test.hash"));
		const reverseKeys = (v: unknown): unknown =>
			Array.isArray(v)
				? v.map(reverseKeys)
				: v && typeof v === "object"
					? Object.fromEntries(
							Object.entries(v)
								.reverse()
								.map(([k, x]) => [k, reverseKeys(x)]),
						)
					: v;
		const reordered = parseDefinition(reverseKeys(a));
		const withDefaults = parseDefinition({
			...draftReviewDefinition("test.hash"),
			steps: {
				...draftReviewDefinition("test.hash").steps,
				draft: { ...a.steps.draft },
			},
		});
		expect(hashDefinition(reordered)).toBe(hashDefinition(a));
		expect(hashDefinition(withDefaults)).toBe(hashDefinition(a));
		const changed = parseDefinition({ ...draftReviewDefinition("test.hash"), version: 2 });
		expect(hashDefinition(changed)).not.toBe(hashDefinition(a));
	});

	it("keeps approval kinds in step with the database", () => {
		expect([...contractApprovalKinds]).toEqual([...dbApprovalKinds]);
	});
});
