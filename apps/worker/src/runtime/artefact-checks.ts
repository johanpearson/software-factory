// Checks on an artefact's content before the worker commits it. The agent's own claim that the file
// is fine is not evidence, and a defect found here costs one retry instead of surfacing at the
// approval, or later when the engine reads the verdict from the file (#81).
import { readFileSync } from "node:fs";
import { parseAssessmentFrontMatter, parseStory } from "@factory/contracts";
import type { FoundArtefact } from "./produces.ts";

const CHECKS: Readonly<Record<string, (text: string) => string | undefined>> = {
	opportunity_assessment: (text) => {
		const parsed = parseAssessmentFrontMatter(text);
		return parsed.ok ? undefined : `front matter: ${parsed.error}`;
	},
	product_story: (text) => {
		const parsed = parseStory(text);
		return parsed.ok ? undefined : parsed.error;
	},
};

/** One message per file that fails its type's check; empty when all pass or have no check. */
export function checkArtefacts(cwd: string, found: readonly FoundArtefact[]): string[] {
	return found.flatMap(({ type, path }) => {
		const check = CHECKS[type];
		if (!check) return [];
		const problem = check(readFileSync(`${cwd}/${path}`, "utf8"));
		return problem ? [`${path}: ${problem}`] : [];
	});
}
