// Tests that start a real assessment register the workflows the API ships, not a stand-in, so a
// change to ai/workflows/ cannot pass here while breaking the idea routes. Registering the same
// content twice is a no-op, so any test file may call this.
import { fileURLToPath } from "node:url";
import type { Actor, WorkflowEngine } from "@factory/engine";
import { loadWorkflowFiles } from "../src/workflow-files.ts";

export const SHIPPED_AI_DIR = fileURLToPath(new URL("../../../ai", import.meta.url));

export async function registerShippedWorkflows(
	engine: Pick<WorkflowEngine, "registerDefinition">,
	actor: Actor,
): Promise<void> {
	for (const def of loadWorkflowFiles(SHIPPED_AI_DIR)) await engine.registerDefinition(def, actor);
}
