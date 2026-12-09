// Which files are scored, which count as tests, and how one file's text becomes a score.
import { analyse } from "./analyse.ts";
import type { FileRules } from "./config.ts";
import type { Scored } from "./ratchet.ts";
import { scoreFile } from "./score.ts";
import type { RepoPath } from "./types.ts";

export interface SourceFile {
	path: RepoPath;
	text: string;
}

// A file marks itself generated with an `@generated` comment near the top.
const GENERATED = /@generated\b/;

const matches = (pattern: RegExp, path: RepoPath) => pattern.test(path);

export function isScored(path: RepoPath, rules: FileRules): boolean {
	return matches(rules.source, path) && !path.endsWith(".d.ts");
}

export function isTest(path: RepoPath, rules: FileRules): boolean {
	return matches(rules.test, path);
}

/** Undefined for a generated file, which is not scored. */
export function scoreSource(file: SourceFile, rules: FileRules): Scored | undefined {
	if (GENERATED.test(file.text.split("\n", 5).join("\n"))) return undefined;
	const test = isTest(file.path, rules);
	return scoreFile(analyse(file.path, file.text, { closeDuplicates: !test }), { test });
}
