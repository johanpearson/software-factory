// The front-matter of `opportunity-assessment.md`. The workflow asks for it, the worker checks it
// before the file is committed, and the engine copies it to the idea once the operator approves
// (#81). One schema, so the three cannot drift apart.
import { z } from "zod";
import { readFrontMatter } from "./front-matter.ts";

export const assessmentVerdicts = ["pursue", "park", "drop"] as const;

export const OpportunityAssessmentFrontMatter = z.strictObject({
	verdict: z.enum(assessmentVerdicts),
	score: z.int().min(0).max(100),
});
export type OpportunityAssessmentFrontMatter = z.infer<typeof OpportunityAssessmentFrontMatter>;

export type FrontMatterResult =
	| { ok: true; value: OpportunityAssessmentFrontMatter }
	| { ok: false; error: string };

function validate(fields: Record<string, string>): FrontMatterResult {
	const parsed = OpportunityAssessmentFrontMatter.safeParse({
		...fields,
		// Numbers arrive as text; anything that is not plain digits stays text and fails the schema.
		...(fields.score !== undefined && /^-?\d+(\.\d+)?$/.test(fields.score)
			? { score: Number(fields.score) }
			: {}),
	});
	if (parsed.success) return { ok: true, value: parsed.data };
	return {
		ok: false,
		error: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
	};
}

/** Reads the leading `---` block of an opportunity assessment. */
export function parseAssessmentFrontMatter(markdown: string): FrontMatterResult {
	const read = readFrontMatter(markdown);
	return read.ok ? validate(read.fields) : read;
}
