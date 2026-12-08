// The front-matter of `opportunity-assessment.md`. The workflow asks for it, the worker checks it
// before the file is committed, and the engine copies it to the idea once the operator approves
// (#81). One schema, so the three cannot drift apart.
import { z } from "zod";

export const assessmentVerdicts = ["pursue", "park", "drop"] as const;

export const OpportunityAssessmentFrontMatter = z.strictObject({
	verdict: z.enum(assessmentVerdicts),
	score: z.int().min(0).max(100),
});
export type OpportunityAssessmentFrontMatter = z.infer<typeof OpportunityAssessmentFrontMatter>;

export type FrontMatterResult =
	| { ok: true; value: OpportunityAssessmentFrontMatter }
	| { ok: false; error: string };

type Fields = { ok: true; fields: Record<string, string> } | { ok: false; error: string };

/** The lines between the `---` markers, or what is wrong with the markers. */
function frontMatterLines(
	markdown: string,
): { ok: true; lines: string[] } | { ok: false; error: string } {
	const lines = markdown.replace(/^﻿/, "").split(/\r?\n/);
	if (lines[0]?.trim() !== "---") return { ok: false, error: "the file does not start with ---" };
	const end = lines.findIndex((l, i) => i > 0 && l.trim() === "---");
	if (end === -1) return { ok: false, error: "the front matter is not closed with ---" };
	return { ok: true, lines: lines.slice(1, end) };
}

/** One `key: value` line, with matching quotes around the value removed. */
function readLine(line: string): [key: string, value: string] | undefined {
	const match = /^([a-z_]+):\s*(.*?)\s*$/.exec(line);
	if (!match) return undefined;
	const [, key, raw] = match as unknown as [string, string, string];
	return [key, raw.replace(/^(["'])(.*)\1$/, "$2")];
}

function readFields(lines: string[]): Fields {
	const fields: Record<string, string> = {};
	for (const line of lines) {
		if (line.trim() === "") continue;
		const entry = readLine(line);
		if (!entry) return { ok: false, error: `cannot read front-matter line "${line}"` };
		const [key, value] = entry;
		if (key in fields) return { ok: false, error: `"${key}" appears twice` };
		fields[key] = value;
	}
	return { ok: true, fields };
}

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

/**
 * Reads the leading `---` block. It accepts only flat `key: value` lines, on purpose: the file is
 * written by an agent, so a small strict grammar is safer than a general YAML parser.
 */
export function parseAssessmentFrontMatter(markdown: string): FrontMatterResult {
	const front = frontMatterLines(markdown);
	if (!front.ok) return front;
	const read = readFields(front.lines);
	return read.ok ? validate(read.fields) : read;
}
