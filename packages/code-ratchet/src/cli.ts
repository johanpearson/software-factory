// `pnpm ratchet`: checks that this change makes no file's score worse (ADR 0011).
//   pnpm ratchet          score changed files against where the branch left main; exit 1 on a problem
//   pnpm ratchet --list   also list every file below 10, worst first
// Settings come from `code-ratchet.config.json` at the repo root, if there is one (config.ts). The
// base is `origin/main` unless the file or RATCHET_BASE names another ref.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type CodebaseScore, type CodebaseScores, scoreCodebase } from "./codebase.ts";
import { ConfigError, loadConfig, type RatchetConfig } from "./config.ts";
import {
	changedFiles,
	findRepoRoot,
	listFiles,
	listFilesAt,
	mergeBase,
	type Repo,
	readAt,
} from "./git.ts";
import { type Change, checkChanges, type Problem, type Scored } from "./ratchet.ts";
import { isScored, scoreSource } from "./source.ts";
import type { RepoPath, Revision } from "./types.ts";

const root = findRepoRoot();
const config = readConfig();
const { files: rules, threshold } = config;
const repo: Repo = { root, roots: config.roots };
const ref = config.base;
// pnpm passes a `--` separator through to the script, so look for the flag anywhere.
const list = process.argv.slice(2).includes("--list");

function readConfig(): RatchetConfig {
	try {
		return loadConfig({ root, env: process.env });
	} catch (err) {
		if (!(err instanceof ConfigError)) throw err;
		console.error(err.message);
		process.exit(2);
	}
}

function scoreNow(path: RepoPath): Scored | undefined {
	try {
		return scoreSource({ path, text: readFileSync(join(repo.root, path), "utf8") }, rules);
	} catch (err) {
		// Listed by git but deleted in the working tree.
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw err;
	}
}

function changes(repo: Repo, base: Revision): Change[] {
	return changedFiles(repo, base)
		.filter((file) => isScored(file.path, rules))
		.flatMap((file) => {
			const now = scoreNow(file.path);
			if (!now) return [];
			const before = file.basePath
				? scoreSource({ path: file.basePath, text: readAt(repo, base, file.basePath) }, rules)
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
		.filter((path) => isScored(path, rules))
		.flatMap((path) => {
			const scored = scoreNow(path);
			return scored && scored.score < threshold ? [{ path, score: scored.score }] : [];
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
		.filter((path) => isScored(path, rules))
		.flatMap((path) => {
			try {
				return [{ path, text: readFileSync(join(repo.root, path), "utf8") }];
			} catch {
				return [];
			}
		});
	return scoreCodebase(files, rules);
}

function codebaseAt(base: Revision): CodebaseScores {
	const files = listFilesAt(repo, base)
		.filter((path) => isScored(path, rules))
		.map((path) => ({ path, text: readAt(repo, base, path) }));
	return scoreCodebase(files, rules);
}

const base = mergeBase(repo, ref);
if (!base) {
	console.error(
		`Cannot find ${ref} to compare with. Run \`git fetch origin main\`, or set RATCHET_BASE.`,
	);
	process.exit(2);
}

const checked = changes(repo, base);
const problems = checkChanges(checked, threshold);
report(problems);
const below = belowThreshold();
if (list) for (const file of below) console.log(`${file.score.toFixed(2)}  ${file.path}`);
printCodebase("Codebase", codebaseNow());
if (list) printCodebase(`Codebase at ${ref}`, codebaseAt(base));
const summary = `${checked.length} changed file(s) checked against ${ref}; ${below.length} file(s) in the repo below ${threshold}.`;
if (problems.length > 0) {
	console.error(`\nCode ratchet: ${problems.length} file(s) failed. ${summary}`);
	process.exitCode = 1;
} else {
	console.log(`Code ratchet: no file got worse. ${summary}`);
}
