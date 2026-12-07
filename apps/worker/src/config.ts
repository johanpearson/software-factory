import { homedir } from "node:os";
import { posix } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const absolutePath = z.string().refine((p) => posix.isAbsolute(p), "must be an absolute path");

// The worker token is a secret and comes from the resolver (FACTORY_WORKER_TOKEN).
export const Config = z.object({
	FACTORY_API_URL: z.url().default("http://localhost:4000"),
	// The product repository's main checkout; each run gets a worktree of it.
	FACTORY_REPO_DIR: absolutePath,
	FACTORY_WORKSPACES_DIR: absolutePath.default(() => posix.join(homedir(), "factory/workspaces")),
	// Roles and prompts are part of the worker's own checkout (`ai/`), not the product repo.
	FACTORY_AI_DIR: absolutePath.default(() =>
		fileURLToPath(new URL("../../../ai", import.meta.url)),
	),
});
export type Config = z.infer<typeof Config>;
