// A small, strict reader for the `---` block at the top of a document an agent wrote. It accepts
// only flat `key: value` lines, on purpose: a small grammar is safer than a general YAML parser.

type Fields = { ok: true; fields: Record<string, string> } | { ok: false; error: string };

/** What a document's front matter says, and the markdown after it. */
export type FrontMatter =
	| { ok: true; fields: Record<string, string>; body: string }
	| { ok: false; error: string };

/** The lines between the `---` markers, or what is wrong with the markers. */
function frontMatterLines(
	markdown: string,
): { ok: true; lines: string[]; body: string } | { ok: false; error: string } {
	const lines = markdown.replace(/^﻿/, "").split(/\r?\n/);
	if (lines[0]?.trim() !== "---") return { ok: false, error: "the file does not start with ---" };
	const end = lines.findIndex((l, i) => i > 0 && l.trim() === "---");
	if (end === -1) return { ok: false, error: "the front matter is not closed with ---" };
	return { ok: true, lines: lines.slice(1, end), body: lines.slice(end + 1).join("\n") };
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

export function readFrontMatter(markdown: string): FrontMatter {
	const front = frontMatterLines(markdown);
	if (!front.ok) return front;
	const read = readFields(front.lines);
	return read.ok ? { ok: true, fields: read.fields, body: front.body } : read;
}
