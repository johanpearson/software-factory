import { inject } from "vitest";
import { type Actor, WorkflowEngine } from "../src/index.ts";

export const operator: Actor = { type: "operator", id: "operator" };
export const worker: Actor = { type: "worker", id: "test-worker" };

export const appRoleUrl = () => inject("appUrl");

export async function startEngine(): Promise<WorkflowEngine> {
	const engine = new WorkflowEngine({
		connectionString: appRoleUrl(),
		pollingIntervalSeconds: 0.5,
	});
	await engine.start();
	return engine;
}
