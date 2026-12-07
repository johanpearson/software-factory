import { query } from "@anthropic-ai/claude-agent-sdk";
import { createLogger, createSecretResolver, envSource, Redactor, reveal } from "@factory/secrets";
import { ApiError, createWorkerApi } from "./api-client.ts";
import { Config } from "./config.ts";
import { checkPushToken } from "./github-token-check.ts";
import { createGitPublisher } from "./runtime/publish-artefacts.ts";
import { createPullRequestOpener } from "./runtime/pull-request.ts";
import { loadRoles } from "./runtime/role-files.ts";
import { runJob } from "./runtime/run-job.ts";
import { assertSubscriptionEnvironment } from "./subscription-guard.ts";

// One redactor for the resolver and the logger: the token cannot reach a log line unmasked.
const redactor = new Redactor();
const secrets = createSecretResolver({ sources: [envSource(process.env)], redactor });
const log = createLogger({ name: "worker", redactor });

const LEASE_WAIT_SECONDS = 20;
const MAX_BACKOFF_MS = 30_000;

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

	// Without both the repository and the push token, steps that declare artefacts fail clearly
	// instead of leaving the operator to read the branch by hand.
	const pushToken = await secrets.find("FACTORY_WORKER_GITHUB_TOKEN");
	if (config.FACTORY_INCUBATOR_REPO && pushToken) {
		// A token GitHub will not accept never recovers, so stop now, as for a revoked API token.
		const check = await checkPushToken({ repo: config.FACTORY_INCUBATOR_REPO, token: pushToken });
		if (check.ok === false) throw new Error(check.problem);
		if (check.ok === "unknown") {
			log.warn({ reason: check.reason }, "could not check the GitHub push token; continuing");
		}
	}
	const publisher =
		config.FACTORY_INCUBATOR_REPO && pushToken
			? createGitPublisher({
					repo: config.FACTORY_INCUBATOR_REPO,
					token: pushToken,
					redact: (text) => redactor.redact(text),
					openPullRequest: createPullRequestOpener({
						repo: config.FACTORY_INCUBATOR_REPO,
						token: pushToken,
						redact: (text) => redactor.redact(text),
					}),
				})
			: undefined;
	if (!publisher) {
		log.warn(
			"FACTORY_INCUBATOR_REPO or FACTORY_WORKER_GITHUB_TOKEN is not set; artefact steps will fail",
		);
	}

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
				roles,
				startSession: ({ prompt, options }) => query({ prompt, options }),
				workerEnv: process.env,
				repoDir: config.FACTORY_REPO_DIR,
				workspacesRoot: config.FACTORY_WORKSPACES_DIR,
				log,
				publisher,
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
