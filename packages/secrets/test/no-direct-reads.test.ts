import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { expect, it } from "vitest";
import { SECRET_NAMES } from "../src/index.ts";
import { filesOutsideSecrets, repoRoot } from "./repo-files.ts";

it("nothing outside @factory/secrets reads a secret from the environment", () => {
	const names = SECRET_NAMES.join("|");
	// `process.env.NAME`, `env.NAME`, `env["NAME"]`, or NAME as a schema key in a config object.
	// String.raw keeps the backslashes: in a plain template literal `\b` is a backspace character.
	const direct = new RegExp(
		String.raw`env\.(${names})\b|env\[["'](${names})["']\]|^\s*(${names}):\s*z\.`,
		"m",
	);
	const offenders: string[] = [];
	for (const file of filesOutsideSecrets((name) => name.endsWith(".ts"))) {
		if (direct.test(readFileSync(file, "utf8"))) offenders.push(relative(repoRoot, file));
	}
	expect(offenders).toEqual([]);
});
