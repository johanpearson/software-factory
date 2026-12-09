import { describe, expect, it } from "vitest";
import { parseStory } from "../src/story.ts";

const story = (front: string, body: string) => `---\n${front}\n---\n\n${body}\n`;
const GOOD_BODY = "## Story\n\nAs a dev, I want x.\n\n## Acceptance criteria\n\n- It does x.\n";

describe("parseStory", () => {
	it("accepts an id, a title and a list of acceptance criteria", () => {
		const parsed = parseStory(story("id: US-001\ntitle: Capture an idea", GOOD_BODY));
		expect(parsed).toEqual({ ok: true, value: { id: "US-001", title: "Capture an idea" } });
	});

	it("accepts numbered criteria and a deeper heading", () => {
		const body = "### Acceptance criteria\n1. It does x.\n";
		expect(parseStory(story("id: a\ntitle: b", body)).ok).toBe(true);
	});

	it.each([
		["no id", story("title: T", GOOD_BODY), /id/],
		["no title", story("id: US-1", GOOD_BODY), /title/],
		["a blank title", story("id: US-1\ntitle:", GOOD_BODY), /title/],
		["an id with a slash", story("id: a/b\ntitle: T", GOOD_BODY), /id/],
		["no front matter", GOOD_BODY, /start with ---/],
		[
			"no acceptance criteria heading",
			story("id: US-1\ntitle: T", "## Story\n\n- a\n"),
			/acceptance criteria/,
		],
		[
			"an empty acceptance criteria section",
			story("id: US-1\ntitle: T", "## Acceptance criteria\n\n## Notes\n- a\n"),
			/acceptance criteria/,
		],
		[
			"a list that belongs to the next section",
			story("id: US-1\ntitle: T", "## Acceptance criteria\nTBD\n\n## Notes\n- a\n"),
			/acceptance criteria/,
		],
	])("refuses %s", (_what, text, message) => {
		const parsed = parseStory(text);
		expect(parsed.ok).toBe(false);
		if (!parsed.ok) expect(parsed.error).toMatch(message);
	});
});
