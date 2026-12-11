#!/usr/bin/env node
// Brings both checkouts up to date after changes land on main: the Windows one (API, dashboard,
// database) and the WSL one the worker runs from. Run it with `pnpm update-all`.
//
//   pnpm update-all                  both checkouts
//   pnpm update-all --only=windows   skip the WSL checkout
//   pnpm update-all --only=wsl       skip the Windows checkout
//
// It never starts or stops anything. The API and the dashboard restart themselves when files
// change (tsx watch, Vite). The worker does not, so the script says when to restart it.
//
// Written in Node, not bash: on Windows `bash` on the PATH is usually WSL's, which runs git
// without the Windows credentials and SSH keys this checkout uses.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const distro = process.env.FACTORY_WSL_DISTRO ?? "Ubuntu-22.04";
const wslDir = process.env.FACTORY_WSL_DIR ?? "~/factory/software-factory";

// Paths whose change in the WSL checkout means the worker has new code to load.
const WORKER_PATHS = [
	"apps/worker/",
	"packages/ai-gateway/",
	"packages/contracts/",
	"packages/secrets/",
	"ai/",
	"scripts/worker-wsl.sh",
];

const only =
	process.argv
		.slice(2)
		.find((a) => a.startsWith("--only="))
		?.slice(7) ?? "both";
const unknown = process.argv.slice(2).filter((a) => !/^--only=(windows|wsl)$/.test(a));
if (unknown.length > 0 || !["both", "windows", "wsl"].includes(only)) {
	console.error(`update: unknown option ${unknown.join(" ")} (use --only=windows or --only=wsl)`);
	process.exit(2);
}

const step = (title) => console.log(`\n==> ${title}`);
const die = (message) => {
	console.error(`update: ${message}`);
	process.exit(1);
};

/** Runs a fixed command line through the shell, so `pnpm` (a .cmd on Windows) resolves. */
function sh(commandLine, { allowFail = false } = {}) {
	const result = spawnSync(commandLine, { cwd: root, shell: true, stdio: "inherit" });
	if (result.status !== 0 && !allowFail) die(`"${commandLine}" failed`);
	return result.status === 0;
}

function git(...args) {
	const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
	if (result.status !== 0) die(`git ${args.join(" ")} failed: ${result.stderr.trim()}`);
	return result.stdout.trim();
}

/** Runs a script in the WSL checkout in an interactive shell, which is what loads nvm. */
function wsl(script, { quiet = false } = {}) {
	const result = spawnSync("wsl.exe", ["-d", distro, "--cd", wslDir, "--", "bash", "-ic", script], {
		encoding: "utf8",
	});
	if (result.error) die(`could not run wsl.exe: ${result.error.message}. Use --only=windows`);
	const text = `${result.stdout}${result.stderr}`
		.replaceAll("\r", "")
		.split("\n")
		.filter((line) => !/no job control|cannot set terminal process group/.test(line))
		.join("\n")
		.trim();
	if (!quiet && text) console.log(text.split("\n").slice(-15).join("\n"));
	if (result.status !== 0) die(`in WSL, "${script}" failed${quiet ? `: ${text}` : ""}`);
	return text;
}

let workerNeedsRestart = false;
let envExampleChanged = false;

if (only !== "wsl") {
	step("Windows checkout");
	const branch = git("rev-parse", "--abbrev-ref", "HEAD");
	if (branch !== "main")
		die(`this checkout is on '${branch}', not main. Switch with: git checkout main`);
	// Untracked files cannot conflict with a fast-forward pull, so only tracked changes block it.
	if (git("status", "--porcelain", "--untracked-files=no"))
		die("there are uncommitted changes. Commit or stash them first");
	const before = git("rev-parse", "HEAD");
	sh("git pull --ff-only origin main");
	const after = git("rev-parse", "HEAD");
	if (before === after) {
		console.log("already up to date");
	} else {
		console.log(git("--no-pager", "log", "--oneline", `${before}..${after}`));
		envExampleChanged = git("diff", "--name-only", before, after)
			.split("\n")
			.includes(".env.example");
	}
	sh("pnpm install --frozen-lockfile");
	sh("pnpm db:up");
	sh("pnpm db:migrate");
}

if (only !== "windows") {
	step(`WSL checkout (${distro}:${wslDir})`);
	const readSha = () => /^[0-9a-f]{40}$/m.exec(wsl("git rev-parse HEAD", { quiet: true }))?.[0];
	const before = readSha();
	if (!before)
		die(`could not read the WSL checkout at ${wslDir}. Is the path right? (FACTORY_WSL_DIR)`);
	wsl("git pull --ff-only origin main && pnpm install --frozen-lockfile");
	const after = readSha();
	if (before === after) {
		console.log("already up to date");
	} else {
		console.log(wsl(`git --no-pager log --oneline ${before}..${after}`, { quiet: true }));
		const changed = wsl(`git diff --name-only ${before} ${after}`, { quiet: true }).split("\n");
		workerNeedsRestart = changed.some((file) => WORKER_PATHS.some((p) => file.startsWith(p)));
	}
}

step("Checks");
// `pnpm doctor` is a pnpm built-in that prints nothing; `run` calls our script.
sh("pnpm run doctor", { allowFail: true });

console.log();
if (only === "windows") {
	console.log("WSL was skipped. If the worker's code changed, run: pnpm update-all --only=wsl");
} else if (workerNeedsRestart) {
	console.log("Restart the worker (Ctrl+C in its window, then: pnpm worker). It has new code.");
} else {
	console.log("The worker has no new code. No restart needed.");
}
if (envExampleChanged)
	console.log(".env.example changed. Compare it with your .env for new settings.");
console.log("The API and the dashboard reload themselves if 'pnpm dev' is running.");
