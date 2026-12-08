// `pnpm health`: checks that this change makes no file's code health worse (ADR 0011).
//   pnpm health          score changed files against where the branch left main; exit 1 on a problem
//   pnpm health --list   also list every file below 10, worst first
// The base is `origin/main`; set HEALTH_BASE to compare with another ref.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type CodebaseScore, type CodebaseScores, scoreCodebase } from "./codebase.ts";
import {
	changedFiles,
	listFiles,
	listFilesAt,
	mergeBase,
	openRepo,
	type Repo,
	readAt,
} from "./git.ts";
import { type Change, checkChanges, type Problem, type Scored, THRESHOLD } from "./ratchet.ts";
import { isScored, ROOTS, scoreSource } from "./source.ts";
import { asRevision, type RepoPath, type Revision } from "./types.ts";

const repo = openRepo(ROOTS);
const ref = asRevision(process.env.HEALTH_BASE ?? "origin/main");
// pnpm passes a `--` separator through to the script, so look for the flag anywhere.
const list = process.argv.slice(2).includes("--list");

function scoreNow(path: RepoPath): Scored | undefined {
	try {
		return scoreSource({ path, text: readFileSync(join(repo.root, path), "utf8") });
	} catch (err) {
		// Listed by git but deleted in the working tree.
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw err;
	}
}

function changes(repo: Repo, base: Revision): Change[] {
	return changedFiles(repo, base)
		.filter((file) => isScored(file.path))
		.flatMap((file) => {
			const now = scoreNow(file.path);
			if (!now) return [];
			const before = file.basePath
				? scoreSource({ path: file.basePath, text: readAt(repo, base, file.basePath) })
				: undefined;
			return [{ path: file.path, now, ...(before ? { base: before } : {}) }];
		});
}

function report(problems: Problem[]): void {
	for (const problem of problems) {
		console.error(`\n${problem.path} ${problem.message}`);
		for (const f of problem.findings) {
			console.error(
				`  ${problem.path}:${f.line}  ${f.rule}  ${f.message}  (−${f.penalty.toFixed(2)})`,
			);
		}
	}
}

function belowThreshold(): { path: RepoPath; score: number }[] {
	return listFiles(repo)
		.filter(isScored)
		.flatMap((path) => {
			const scored = scoreNow(path);
			return scored && scored.score < THRESHOLD ? [{ path, score: scored.score }] : [];
		})
		.sort((a, b) => a.score - b.score);
}

function describe(label: string, score: CodebaseScore): string {
	const { files, weighted, mean, atTen } = score;
	return `${label}: ${weighted.toFixed(2)} weighted by lines, ${mean.toFixed(2)} mean, ${atTen} of ${files} files at 10`;
}

function printCodebase(label: string, scores: CodebaseScores): void {
	console.log(describe(`${label} source`, scores.source));
	console.log(describe(`${label} tests`, scores.tests));
}

function codebaseNow(): CodebaseScores {
	const files = listFiles(repo)
		.filter(isScored)
		.flatMap((path) => {
			try {
				return [{ path, text: readFileSync(join(repo.root, path), "utf8") }];
			} catch {
				return [];
			}
		});
	return scoreCodebase(files);
}

function codebaseAt(base: Revision): CodebaseScores {
	const files = listFilesAt(repo, base)
		.filter(isScored)
		.map((path) => ({ path, text: readAt(repo, base, path) }));
	return scoreCodebase(files);
}

const base = mergeBase(repo, ref);
if (!base) {
	console.error(
		`Cannot find ${ref} to compare with. Run \`git fetch origin main\`, or set HEALTH_BASE.`,
	);
	process.exit(2);
}

const checked = changes(repo, base);
const problems = checkChanges(checked);
report(problems);
const below = belowThreshold();
if (list) for (const file of below) console.log(`${file.score.toFixed(2)}  ${file.path}`);
printCodebase("Codebase", codebaseNow());
if (list) printCodebase(`Codebase at ${ref}`, codebaseAt(base));
const summary = `${checked.length} changed file(s) checked against ${ref}; ${below.length} file(s) in the repo below ${THRESHOLD}.`;
if (problems.length > 0) {
	console.error(`\nCode health: ${problems.length} file(s) failed. ${summary}`);
	process.exitCode = 1;
} else {
	console.log(`Code health: no file got worse. ${summary}`);
}
