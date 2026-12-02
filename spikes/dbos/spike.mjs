// Phase 1a spike: does DBOS Transact fit the factory's approval-gated workflows?
// Usage: node spike.mjs <start|send|recover|status> <workflowId> [decision]
// APP_VERSION env pins applicationVersion (default "v1").
import { DBOS, DBOSClient } from "@dbos-inc/dbos-sdk";

const [mode, workflowId, decision] = process.argv.slice(2);
const systemDatabaseUrl =
	process.env.DBOS_SYSTEM_DATABASE_URL ??
	"postgresql://factory:factory-local@127.0.0.1:5442/factory_dbos_sys";
const applicationVersion = process.env.APP_VERSION ?? "v1";

const draftStep = DBOS.registerStep(async (id) => `draft-for-${id}`, { name: "draft" });
const finalizeStep = DBOS.registerStep(async (d) => `finalized:${d}`, { name: "finalize" });

const approvalFlow = DBOS.registerWorkflow(
	async (id) => {
		await draftStep(id);
		// Approvals can wait for days; a week here.
		const d = await DBOS.recv("decision", { timeoutSeconds: 7 * 24 * 3600 });
		if (d === null) return "timed-out";
		return finalizeStep(d);
	},
	{ name: "approvalFlow" },
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function launch() {
	DBOS.setConfig({
		name: "factory-spike",
		applicationVersion,
		systemDatabaseUrl,
		logLevel: "warn",
	});
	await DBOS.launch();
}

async function printSteps(id) {
	const steps = (await DBOS.listWorkflowSteps(id)) ?? [];
	console.log(`steps: ${steps.map((s) => s.name).join(" -> ") || "(none)"}`);
}

if (mode === "start") {
	await launch();
	await DBOS.startWorkflow(approvalFlow, { workflowID: workflowId })(workflowId);
	for (let i = 0; i < 50; i++) {
		const steps = (await DBOS.listWorkflowSteps(workflowId)) ?? [];
		if (steps.some((s) => s.name === "draft" && s.completedAtEpochMs)) break;
		await sleep(100);
	}
	await sleep(500); // let it enter recv
	const status = await DBOS.getWorkflowStatus(workflowId);
	console.log(`[${applicationVersion}] started ${workflowId}: ${status?.status}`);
	await printSteps(workflowId);
	console.log("simulating crash (exit without shutdown)");
	process.exit(1);
}

if (mode === "send") {
	const client = await DBOSClient.create({ systemDatabaseUrl });
	await client.send(workflowId, decision, "decision", `decision-${workflowId}`);
	console.log(`sent '${decision}' to ${workflowId} with no DBOS process running`);
	await client.destroy();
}

if (mode === "status") {
	const client = await DBOSClient.create({ systemDatabaseUrl });
	const s = await client.getWorkflow(workflowId);
	console.log(
		`${workflowId}: ${s?.status} appVersion=${s?.applicationVersion} output=${JSON.stringify(s?.output)}`,
	);
	await client.destroy();
}

if (mode === "recover") {
	await launch();
	let status;
	for (let i = 0; i < 60; i++) {
		status = await DBOS.getWorkflowStatus(workflowId);
		if (status?.status === "SUCCESS" || status?.status === "ERROR") break;
		await sleep(250);
	}
	console.log(
		`[${applicationVersion}] after relaunch ${workflowId}: ${status?.status} output=${JSON.stringify(status?.output)}`,
	);
	await printSteps(workflowId);
	await DBOS.shutdown();
}
