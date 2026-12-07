#!/usr/bin/env node
// First-time local setup: install, .env, database, operator login. Safe to re-run.
// Not automated on purpose: Claude sign-in, GitHub tokens, the authenticator app, worker enrolment.
import { spawn } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { envValue, root, sh } from "./lib.mjs";

const die = (message) => {
	console.error(`bootstrap: ${message}`);
	process.exit(1);
};
const run = (command) => {
	if (sh(command).status !== 0) die(`"${command}" failed`);
};

run("pnpm install");

const envPath = join(root, ".env");
if (!existsSync(envPath)) {
	copyFileSync(join(root, ".env.example"), envPath);
	console.log("bootstrap: created .env from .env.example");
}

run("pnpm db:up");
// Wait for the healthcheck, then migrate.
run("docker compose up -d --wait postgres");
run("pnpm db:migrate");

const hasHash = Boolean(envValue("OPERATOR_PASSWORD_HASH"));
const hasTotp = Boolean(envValue("OPERATOR_TOTP_SECRET"));
if (hasHash !== hasTotp) {
	// Appending a second pair would duplicate a key and replace the authenticator entry.
	die(
		".env has only one of OPERATOR_PASSWORD_HASH and OPERATOR_TOTP_SECRET. Fix it by hand (or remove both and re-run); nothing was changed.",
	);
}

if (hasHash) {
	console.log("bootstrap: operator login already in .env, leaving it alone");
} else {
	// Echo the output as it arrives, so the password prompt stays usable, and keep a copy in
	// memory only: it holds secrets and never touches disk except through .env.
	const captured = await new Promise((resolve, reject) => {
		const child = spawn("pnpm --filter @factory/api auth:setup", {
			cwd: root,
			shell: true,
			stdio: ["inherit", "pipe", "inherit"],
		});
		let out = "";
		child.stdout.on("data", (chunk) => {
			process.stdout.write(chunk);
			out += chunk;
		});
		child.on("error", reject);
		child.on("close", (code) =>
			code === 0 ? resolve(out) : reject(new Error(`auth:setup exited with ${code}`)),
		);
	}).catch((error) => die(error.message));

	const values = captured.match(/^OPERATOR_(?:PASSWORD_HASH|TOTP_SECRET)=.*$/gm);
	if (values?.length !== 2) die("no login values captured; .env unchanged");
	const current = readFileSync(envPath, "utf8");
	appendFileSync(envPath, `${current.endsWith("\n") ? "" : "\n"}${values.join("\n")}\n`);
	console.log(
		"bootstrap: wrote OPERATOR_* to .env. Add the TOTP secret above to your authenticator app.",
	);
}

console.log("\nStill manual:");
sh("node scripts/doctor.mjs");
