import { loadAiConfig } from "@factory/ai-gateway";
import { createLogger, createSecretResolver, envSource, Redactor, reveal } from "@factory/secrets";
import { createWorkerApi } from "./api-client.ts";
import { Config } from "./config.ts";
import { checkPushToken } from "./github-token-check.ts";
import { leaseLoops } from "./lease-loop.ts";
import { createBaseRefresher } from "./runtime/base-branch.ts";
import { createGitHubApi } from "./runtime/github-api.ts";
import { createPullClient } from "./runtime/github-pulls.ts";
import { KeyedLock } from "./runtime/keyed-lock.ts";
import { createGitPublisher } from "./runtime/publish-artefacts.ts";
import { createPullRequestOpener } from "./runtime/pull-request.ts";
import { type RunJobDeps, runJob } from "./runtime/run-job.ts";
import { createSubscriptionRuntime } from "./runtime/subscription/subscription-runtime.ts";
import { assertSubscriptionEnvironment } from "./subscription-guard.ts";

// One redactor for the resolver and the logger: the token cannot reach a log line unmasked.
const redactor = new Redactor();
const secrets = createSecretResolver({ sources: [envSource(process.env)], redactor });
const log = createLogger({ name: "worker", redactor });

type WorkerConfig = ReturnType<typeof Config.parse>;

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
			log.info({ signal }, "stopping after the current jobs");
			stop.abort();
		});
	}
	return stop;
}

async function main(): Promise<void> {
	assertSubscriptionEnvironment(process.env);
	const config = Config.parse(process.env);
	// A bad role file stops the worker here, naming the file, not at the first job that needs it.
	const { roles } = loadAiConfig(config.FACTORY_AI_DIR);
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
	const deps: RunJobDeps = {
		api,
		roles,
		runtime: createSubscriptionRuntime({ workerEnv: process.env }),
		repoDir: config.FACTORY_REPO_DIR,
		workspacesRoot: config.FACTORY_WORKSPACES_DIR,
		log,
		lock: new KeyedLock(),
		...incubator,
	};
	await leaseLoops({ api, runJob: (job) => runJob(job, deps), stop, log });
	log.info("worker stopped");
}

try {
	await main();
} catch (error) {
	log.fatal({ err: error }, "worker failed");
	process.exitCode = 1;
}
