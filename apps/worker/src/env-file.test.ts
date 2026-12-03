import { describe, expect, it } from "vitest";
import { renderWorkerEnv } from "./env-file.ts";

describe("renderWorkerEnv", () => {
	it("writes one KEY=value line per setting", () => {
		expect(
			renderWorkerEnv({
				apiUrl: "http://localhost:4000",
				token: "fwt_abc-123_x",
				repoDir: "/home/me/factory/repos/app",
			}),
		).toBe(
			"FACTORY_API_URL=http://localhost:4000\nFACTORY_WORKER_TOKEN=fwt_abc-123_x\nFACTORY_REPO_DIR=/home/me/factory/repos/app\n",
		);
	});

	it.each(["a b", "a\nFACTORY_X=1", "$(id)", "`id`", "a;b", "'a'"])(
		"refuses a value with shell or line syntax: %j",
		(repoDir) => {
			expect(() =>
				renderWorkerEnv({ apiUrl: "http://localhost:4000", token: "fwt_x", repoDir }),
			).toThrow(/cannot hold/);
		},
	);
});
