// `pnpm health`: scores the source and checks it against quality/code-health.json.
//   pnpm health               check; exits 1 and lists each finding when a file fails
//   pnpm health --update      raise improved scores, drop files that reached their threshold
//   pnpm health --rebaseline  record every file below its threshold (new rules only; see ADR 0011)
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { analyse } from "./analyse.ts";
import {
	type Baseline,
	checkBaseline,
	type FileResult,
	rebaseline,
	thresholdFor,
	updateBaseline,
} from "./baseline.ts";
import { scoreFile } from "./score.ts";

const ROOTS = ["apps", "packages", "scripts"];
const SOURCE = /\.(ts|tsx|mjs)$/;
const TEST = /(^|\/)(test|e2e)\/|\.(test|spec)\.[a-z]+$/;
// A file marks itself generated with an `@generated` comment near the top.
const GENERATED = /@generated\b/;

const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
const baselinePath = join(root, "quality", "code-health.json");

function sourceFiles(): string[] {
	// Untracked files count too, so a new file is checked before it is committed.
	const out = execFileSync(
		"git",
		["ls-files", "--cached", "--others", "--exclude-standard", "--", ...ROOTS],
		{ cwd: root, encoding: "utf8" },
	);
	return [...new Set(out.split("\n"))]
		.filter((path) => SOURCE.test(path) && !path.endsWith(".d.ts"))
		.sort();
}

function score(path: string): FileResult | undefined {
	let source: string;
	try {
		source = readFileSync(join(root, path), "utf8");
	} catch {
		return undefined; // listed by git but deleted in the working tree
	}
	if (GENERATED.test(source.split("\n", 5).join("\n"))) return undefined;
	const test = TEST.test(path);
	const { score, findings } = scoreFile(analyse(path, source), { test });
	return { path, test, score, findings };
}

function readBaseline(): Baseline {
	try {
		return JSON.parse(readFileSync(baselinePath, "utf8")) as Baseline;
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
		throw err;
	}
}

function writeBaseline(baseline: Baseline): void {
	writeFileSync(baselinePath, `${JSON.stringify(baseline, null, "\t")}\n`);
}

const results = sourceFiles()
	.map(score)
	.filter((r) => r !== undefined);
// pnpm passes a `--` separator through to the script.
const mode = process.argv.slice(2).find((arg) => arg !== "--");

if (mode === "--update" || mode === "--rebaseline") {
	const next = mode === "--update" ? updateBaseline(results, readBaseline()) : rebaseline(results);
	writeBaseline(next);
	console.log(`Wrote ${Object.keys(next).length} files to quality/code-health.json.`);
} else if (mode !== undefined) {
	console.error(`Unknown option ${mode}. Use --update or --rebaseline.`);
	process.exitCode = 2;
}

const baseline = readBaseline();
const problems = checkBaseline(results, baseline);
for (const problem of problems) {
	console.error(`\n${problem.path} ${problem.message}`);
	if (problem.kind === "below-threshold" || problem.kind === "worse") {
		for (const f of problem.findings) {
			console.error(
				`  ${problem.path}:${f.line}  ${f.rule}  ${f.message}  (−${f.penalty.toFixed(2)})`,
			);
		}
	}
}
const below = results.filter((r) => r.score < thresholdFor(r)).length;
if (problems.length > 0) {
	console.error(
		`\nCode health: ${problems.length} file(s) failed. Thresholds: source 9.5, tests 8.`,
	);
	process.exitCode ||= 1;
} else {
	console.log(
		`Code health: ${results.length} files checked, ${below} below threshold and none worse.`,
	);
}
