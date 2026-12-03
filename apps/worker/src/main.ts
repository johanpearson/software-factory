import { query } from "@anthropic-ai/claude-agent-sdk";
import pino from "pino";
import { ApiError, createWorkerApi } from "./api-client.ts";
import { Config } from "./config.ts";
import { runJob } from "./runtime/run-job.ts";
import { assertSubscriptionEnvironment } from "./subscription-guard.ts";

// The token is the worker's only credential; keep it out of any log line that carries config.
const log = pino({ name: "worker", redact: ["token", "config.FACTORY_WORKER_TOKEN"] });

const LEASE_WAIT_SECONDS = 20;
const MAX_BACKOFF_MS = 30_000;

async function main(): Promise<void> {
	assertSubscriptionEnvironment(process.env);
	const config = Config.parse(process.env);
	const api = createWorkerApi({
		baseUrl: config.FACTORY_API_URL,
		token: config.FACTORY_WORKER_TOKEN,
	});

	const stop = new AbortController();
	for (const signal of ["SIGINT", "SIGTERM"] as const) {
		process.once(signal, () => {
			log.info({ signal }, "stopping after the current job");
			stop.abort();
		});
	}

	log.info(
		{ api: config.FACTORY_API_URL, workspaces: config.FACTORY_WORKSPACES_DIR },
		"worker started",
	);
	let backoffMs = 1000;
	// One job at a time: sessions share the operator's Pro limits (02 §6).
	while (!stop.signal.aborted) {
		try {
			const { job } = await api.lease(LEASE_WAIT_SECONDS, stop.signal);
			backoffMs = 1000;
			if (!job) continue;
			log.info(
				{ stepRunId: job.stepRunId, stepKey: job.stepKey, attempt: job.attempt },
				"leased job",
			);
			await runJob(job, {
				api,
				startSession: ({ prompt, options }) => query({ prompt, options }),
				workerEnv: process.env,
				repoDir: config.FACTORY_REPO_DIR,
				workspacesRoot: config.FACTORY_WORKSPACES_DIR,
				log,
			});
		} catch (err) {
			if (stop.signal.aborted) break;
			// A revoked token will never recover; the rest is the API being away or restarting.
			if (err instanceof ApiError && err.status === 401)
				throw new Error("the API rejected the worker token; enrol again");
			log.warn({ err, retryInMs: backoffMs }, "lease failed");
			await new Promise((resolve) => setTimeout(resolve, backoffMs));
			backoffMs = Math.min(backoffMs * 2, MAX_BACKOFF_MS);
		}
	}
	log.info("worker stopped");
}

try {
	await main();
} catch (error) {
	log.fatal({ err: error }, "worker failed");
	process.exitCode = 1;
}
