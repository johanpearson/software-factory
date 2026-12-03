import { homedir } from "node:os";
import { posix } from "node:path";
import { z } from "zod";

const absolutePath = z.string().refine((p) => posix.isAbsolute(p), "must be an absolute path");

export const Config = z.object({
	FACTORY_API_URL: z.url().default("http://localhost:4000"),
	// Issued once by POST /worker/enrol (docs/operations/worker-protocol.md).
	FACTORY_WORKER_TOKEN: z.string().min(1),
	// The product repository's main checkout; each run gets a worktree of it.
	FACTORY_REPO_DIR: absolutePath,
	FACTORY_WORKSPACES_DIR: absolutePath.default(() => posix.join(homedir(), "factory/workspaces")),
});
export type Config = z.infer<typeof Config>;
