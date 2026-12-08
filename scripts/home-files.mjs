// Where the worker keeps its enrolment: the Windows home, or the WSL home when it runs there.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const wslDistro = process.env.FACTORY_WSL_DISTRO ?? "Ubuntu-22.04";

/** True if a file exists in the WSL home, where the worker keeps its enrolment. */
function wslHomeHas(relativePath) {
	const result = spawnSync(
		"wsl.exe",
		["-d", wslDistro, "--", "sh", "-c", `test -f "$HOME/${relativePath}"`],
		{ stdio: "ignore" },
	);
	return result.status === 0;
}

const homeHas = (relativePath) => existsSync(join(homedir(), relativePath));

/** True if the file exists in the Windows home or in the WSL home. */
export const fileInAnyHome = (relativePath) => homeHas(relativePath) || wslHomeHas(relativePath);
