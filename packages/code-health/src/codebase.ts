// One figure for the whole codebase, so progress on a refactoring shows at a glance. Informational
// only: the gate stays per file (ADR 0011).
import type { FileRules } from "./config.ts";
import { isTest, type SourceFile, scoreSource } from "./source.ts";

export interface FileSize {
	score: number;
	lines: number;
}

export interface CodebaseScore {
	files: number;
	/** Mean of file scores weighted by lines, so a large bad file counts for more. */
	weighted: number;
	mean: number;
	atTen: number;
}

export function codebaseScore(files: FileSize[]): CodebaseScore {
	const lines = files.reduce((sum, f) => sum + f.lines, 0);
	const weightedSum = files.reduce((sum, f) => sum + f.score * f.lines, 0);
	const scoreSum = files.reduce((sum, f) => sum + f.score, 0);
	return {
		files: files.length,
		weighted: lines === 0 ? 10 : weightedSum / lines,
		mean: files.length === 0 ? 10 : scoreSum / files.length,
		atTen: files.filter((f) => f.score >= 10).length,
	};
}

export interface CodebaseScores {
	source: CodebaseScore;
	tests: CodebaseScore;
}

const lineCount = (text: string) => text.split(/\r?\n/).length;

/** Scores source and tests separately; generated files are not scored, so they are left out. */
export function scoreCodebase(files: SourceFile[], rules: FileRules): CodebaseScores {
	const sized = files.flatMap((file) => {
		const scored = scoreSource(file, rules);
		if (!scored) return [];
		return [{ test: isTest(file.path, rules), score: scored.score, lines: lineCount(file.text) }];
	});
	return {
		source: codebaseScore(sized.filter((f) => !f.test)),
		tests: codebaseScore(sized.filter((f) => f.test)),
	};
}
