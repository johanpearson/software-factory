// A user story under products/<id>/docs/product/stories/. The worker checks it before commit so a
// story the later stages cannot read costs one retry instead of surfacing at an approval.
import { z } from "zod";
import { readFrontMatter } from "./front-matter.ts";

export const StoryFrontMatter = z.strictObject({
	id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/, "an id such as US-001"),
	title: z.string().min(1).max(200),
});
export type StoryFrontMatter = z.infer<typeof StoryFrontMatter>;

export type StoryResult = { ok: true; value: StoryFrontMatter } | { ok: false; error: string };

const CRITERIA_HEADING = /^#{2,6}\s+acceptance criteria\s*$/i;
const ANY_HEADING = /^#{1,6}\s/;
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+\S/;

/** True when an "Acceptance criteria" heading is followed by a list item before the next heading. */
function hasAcceptanceCriteria(body: string): boolean {
	const lines = body.split(/\r?\n/);
	const heading = lines.findIndex((l) => CRITERIA_HEADING.test(l.trim()));
	if (heading === -1) return false;
	for (const line of lines.slice(heading + 1)) {
		if (ANY_HEADING.test(line.trim())) return false;
		if (LIST_ITEM.test(line)) return true;
	}
	return false;
}

/** A story needs an `id`, a `title` and at least one acceptance criterion under its own heading. */
export function parseStory(markdown: string): StoryResult {
	const read = readFrontMatter(markdown);
	if (!read.ok) return read;
	const parsed = StoryFrontMatter.safeParse(read.fields);
	if (!parsed.success) {
		return {
			ok: false,
			error: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
		};
	}
	if (!hasAcceptanceCriteria(read.body)) {
		return {
			ok: false,
			error: 'no acceptance criteria: add an "## Acceptance criteria" heading with a list',
		};
	}
	return { ok: true, value: parsed.data };
}
