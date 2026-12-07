import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// scripts/worker-wsl.sh is bash for Linux and WSL; Windows developers run it through WSL.
const script = resolve(import.meta.dirname, "../../../scripts/worker-wsl.sh");

/** A fake nvm that only puts a stub `node` on PATH, so no real Node install is needed. */
function sandbox(envFileBody?: string, mode = 0o600) {
	const dir = mkdtempSync(join(tmpdir(), "launcher-"));
	const bin = join(dir, "bin");
	mkdirSync(bin);
	writeFileSync(join(bin, "node"), "#!/bin/sh\n");
	chmodSync(join(bin, "node"), 0o755);
	mkdirSync(join(dir, "nvm"));
	writeFileSync(join(dir, "nvm/nvm.sh"), `nvm() { return 0; }\nexport PATH="${bin}:$PATH"\n`);
	const envFile = join(dir, "worker.env");
	if (envFileBody !== undefined) {
		writeFileSync(envFile, envFileBody);
		chmodSync(envFile, mode);
	}
	return { dir, envFile };
}

function run(envFile: string, nvmDir: string, extra: Record<string, string> = {}) {
	const result = spawnSync("bash", [script], {
		encoding: "utf8",
		// Not the test runner's environment: it may hold anything.
		env: {
			PATH: "/usr/bin:/bin",
			HOME: nvmDir,
			NVM_DIR: join(nvmDir, "nvm"),
			FACTORY_WORKER_ENV_FILE: envFile,
			FACTORY_WORKER_DRY_RUN: "1",
			...extra,
		},
	});
	return { code: result.status, out: result.stdout, err: result.stderr };
}

const goodFile =
	"FACTORY_API_URL=http://localhost:4000\nFACTORY_WORKER_TOKEN=fwt_secret\nFACTORY_REPO_DIR=/home/x/repo\n";

describe.skipIf(process.platform === "win32")("scripts/worker-wsl.sh", () => {
	it("passes only the allow-list, hides the token, and does not leak other variables", () => {
		const { dir, envFile } = sandbox(goodFile);
		const { code, out } = run(envFile, dir, { SOME_OTHER_SECRET: "leak-me" });
		expect(code).toBe(0);
		expect(out).toContain("FACTORY_REPO_DIR=/home/x/repo");
		expect(out).toContain("FACTORY_WORKER_TOKEN=<hidden>");
		expect(out).not.toContain("fwt_secret");
		expect(out).not.toContain("leak-me");
		expect(out).toContain(`PATH=${dir}/bin:`);
	});

	it("passes the incubator settings and hides the push token", () => {
		const { dir, envFile } = sandbox(
			`${goodFile}FACTORY_INCUBATOR_REPO=me/incubator
FACTORY_WORKER_GITHUB_TOKEN=ghp_push_secret
`,
		);
		const { code, out } = run(envFile, dir);
		expect(code).toBe(0);
		expect(out).toContain("FACTORY_INCUBATOR_REPO=me/incubator");
		expect(out).toContain("FACTORY_WORKER_GITHUB_TOKEN=<hidden>");
		expect(out).not.toContain("ghp_push_secret");
	});

	it.each([
		["ANTHROPIC_API_KEY", ""],
		["CLAUDE_CODE_USE_BEDROCK", "1"],
	])("refuses to start when %s is set, even empty", (name, value) => {
		const { dir, envFile } = sandbox(goodFile);
		const { code, err } = run(envFile, dir, { [name]: value });
		expect(code).toBe(1);
		expect(err).toContain(name);
	});

	it("says how to enrol when the env file is missing", () => {
		const { dir, envFile } = sandbox();
		const { code, err } = run(envFile, dir);
		expect(code).toBe(1);
		expect(err).toContain("Enrol first");
	});

	it("refuses an env file other users can read", () => {
		const { dir, envFile } = sandbox(goodFile, 0o644);
		expect(run(envFile, dir).err).toContain("readable by others");
	});

	it("parses the env file without running anything in it", () => {
		const { dir, envFile } = sandbox(`${goodFile}$(touch ${join("PLACEHOLDER", "pwned")})\n`);
		const marker = join(dir, "pwned");
		writeFileSync(envFile, `${goodFile}$(touch ${marker})\n`);
		const { code, err } = run(envFile, dir);
		expect(code).toBe(1);
		expect(err).toContain("line 4");
		expect(existsSync(marker)).toBe(false);
	});
});
