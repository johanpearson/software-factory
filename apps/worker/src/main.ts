import { query } from "@anthropic-ai/claude-agent-sdk";
import { createLogger, createSecretResolver, envSource, Redactor, reveal } from "@factory/secrets";
import { ApiError, createWorkerApi } from "./api-client.ts";
import { Config } from "./config.ts";
import { checkPushToken } from "./github-token-check.ts";
import { createBaseRefresher } from "./runtime/base-branch.ts";
import { createGitHubApi } from "./runtime/github-api.ts";
import { createPullClient } from "./runtime/github-pulls.ts";
import { createGitPublisher } from "./runtime/publish-artefacts.ts";
import { createPullRequestOpener } from "./runtime/pull-request.ts";
import { loadRoles } from "./runtime/role-files.ts";
import { type RunJobDeps, runJob } from "./runtime/run-job.ts";
import { assertSubscriptionEnvironment } from "./subscription-guard.ts";

// One redactor for the resolver and the logger: the token cannot reach a log line unmasked.
const redactor = new Redactor();
const secrets = createSecretResolver({ sources: [envSource(process.env)], redactor });
const log = createLogger({ name: "worker", redactor });

const LEASE_WAIT_SECONDS = 20;
const MAX_BACKOFF_MS = 30_000;

type WorkerConfig = ReturnType<typeof Config.parse>;
type WorkerApi = ReturnType<typeof createWorkerApi>;

/**
 * What steps that touch the incubator need: the publisher, the pull request merger and the base
 * branch refresh. Without both the repository and the push token those steps fail clearly instead
 * of leaving the operator to read the branch by hand.
 */
async function buildIncubator(config: WorkerConfig) {
	const repo = config.FACTORY_INCUBATOR_REPO;
	const token = await secrets.find("FACTORY_WORKER_GITHUB_TOKEN");
	if (!repo || !token) {
		log.warn(
			"FACTORY_INCUBATOR_REPO or FACTORY_WORKER_GITHUB_TOKEN is not set; artefact and merge steps will fail",
		);
		return {};
	}
	// A token GitHub will not accept never recovers, so stop now, as for a revoked API token.
	const check = await checkPushToken({ repo, token });
	if (check.ok === false) throw new Error(check.problem);
	if (check.ok === "unknown") {
		log.warn({ reason: check.reason }, "could not check the GitHub push token; continuing");
	}
	const redact = (text: string) => redactor.redact(text);
	const github = createGitHubApi({ repo, token, redact });
	return {
		publisher: createGitPublisher({
			repo,
			token,
			redact,
			openPullRequest: createPullRequestOpener({ repo, token, redact }),
		}),
		pulls: createPullClient(github),
		refreshBase: createBaseRefresher({ github, token, redact }),
	};
}

function stopOnSignal(): AbortController {
	const stop = new AbortController();
	for (const signal of ["SIGINT", "SIGTERM"] as const) {
		process.once(signal, () => {
			log.info({ signal }, "stopping after the current job");
			stop.abort();
		});
	}
	return stop;
}

/** A revoked token will never recover; the rest is the API being away or restarting. */
function assertRetryable(err: unknown): void {
	if (err instanceof ApiError && err.status === 401) {
		throw new Error("the API rejected the worker token; enrol again");
	}
}

/** One job at a time: sessions share the operator's Pro limits (02 §6). */
async function leaseLoop(stop: AbortController, api: WorkerApi, deps: Omit<RunJobDeps, "api">) {
	let backoffMs = 1000;
	while (!stop.signal.aborted) {
		try {
			const { job } = await api.lease(LEASE_WAIT_SECONDS, stop.signal);
			backoffMs = 1000;
			if (!job) continue;
			log.info(
				{ stepRunId: job.stepRunId, stepKey: job.stepKey, attempt: job.attempt },
				"leased job",
			);
			await runJob(job, { api, ...deps });
		} catch (err) {
			if (stop.signal.aborted) break;
			assertRetryable(err);
			log.warn({ err, retryInMs: backoffMs }, "lease failed");
			await new Promise((resolve) => setTimeout(resolve, backoffMs));
			backoffMs = Math.min(backoffMs * 2, MAX_BACKOFF_MS);
		}
	}
}

async function main(): Promise<void> {
	assertSubscriptionEnvironment(process.env);
	const config = Config.parse(process.env);
	// A bad role file stops the worker here, naming the file, not at the first job that needs it.
	const roles = loadRoles(config.FACTORY_AI_DIR);
	const api = createWorkerApi({
		baseUrl: config.FACTORY_API_URL,
		// Issued once by POST /worker/enrol (docs/operations/worker-protocol.md).
		token: reveal(await secrets.require("FACTORY_WORKER_TOKEN")),
	});
	const incubator = await buildIncubator(config);
	const stop = stopOnSignal();

	log.info(
		{ api: config.FACTORY_API_URL, workspaces: config.FACTORY_WORKSPACES_DIR },
		"worker started",
	);
	await leaseLoop(stop, api, {
		roles,
		startSession: ({ prompt, options }) => query({ prompt, options }),
		workerEnv: process.env,
		repoDir: config.FACTORY_REPO_DIR,
		workspacesRoot: config.FACTORY_WORKSPACES_DIR,
		log,
		...incubator,
	});
	log.info("worker stopped");
}

try {
	await main();
} catch (error) {
	log.fatal({ err: error }, "worker failed");
	process.exitCode = 1;
}
