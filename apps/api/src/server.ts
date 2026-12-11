import { createModelRouter, loadAiConfig } from "@factory/ai-gateway";
import { createDb } from "@factory/db";
import { WorkflowEngine } from "@factory/engine";
import { reveal } from "@factory/secrets";
import { buildApp } from "./app.ts";
import { createOperatorAuth, createWorkerAuthenticate, firstOf } from "./auth/index.ts";
import { bootstrap } from "./bootstrap.ts";
import { operatorPasswordHash, operatorTotpSecret } from "./config.ts";
import { GitHubArtefacts } from "./github-artefacts.ts";
import { loadWorkflowFiles } from "./workflow-files.ts";

const { config, secrets, log } = bootstrap(process.env);
const databaseUrl = reveal(await secrets.require("APP_DATABASE_URL"));
const passwordHash = operatorPasswordHash.parse(
	reveal(await secrets.require("OPERATOR_PASSWORD_HASH")),
);
const totpSecret = operatorTotpSecret.parse(reveal(await secrets.require("OPERATOR_TOTP_SECRET")));

// Without both the token and the repository, approvals bound to artefacts fail closed (the
// engine refuses to decide them) and the content endpoint answers 503.
const githubToken = await secrets.find("GITHUB_TOKEN");
const githubArtefacts =
	githubToken && config.FACTORY_INCUBATOR_REPO
		? new GitHubArtefacts({
				token: reveal(githubToken),
				allowedRepos: [config.FACTORY_INCUBATOR_REPO],
			})
		: undefined;
if (!githubArtefacts) {
	log.warn("GITHUB_TOKEN or FACTORY_INCUBATOR_REPO is not set; artefact approvals are disabled");
}

// The roles load before the engine: the router picks each agent step's model from them when the
// step is leased (#203), and the API and the worker refuse the same files (#202). A changed role
// file takes effect at the next API start.
const aiConfig = loadAiConfig(config.FACTORY_AI_DIR);
const engine = new WorkflowEngine({
	connectionString: databaseUrl,
	artefactResolver: githubArtefacts,
	artefactReader: githubArtefacts,
	// The same list the reader allows, so no row is kept that reading would refuse (#207). Without
	// an incubator nothing can be read, so nothing is recorded either.
	artefactRepos: config.FACTORY_INCUBATOR_REPO ? [config.FACTORY_INCUBATOR_REPO] : [],
	router: createModelRouter(aiConfig),
});
await engine.start();
// A bad file stops the API here, naming the file, instead of failing when someone starts a run.
for (const definition of loadWorkflowFiles(config.FACTORY_AI_DIR, aiConfig.models)) {
	const { created } = await engine.runs.registerDefinition(definition, {
		type: "system",
		id: "api-startup",
	});
	if (created)
		log.info({ key: definition.key, version: definition.version }, "workflow registered");
}
const handle = createDb(databaseUrl);

const operatorAuth = createOperatorAuth({
	handle,
	passwordHash: passwordHash,
	totpSecret: totpSecret,
});
const app = buildApp(
	{
		engine,
		auth: {
			...operatorAuth,
			authenticate: firstOf(operatorAuth.authenticate, createWorkerAuthenticate(engine)),
		},
		artefacts: githubArtefacts,
		incubatorRepo: config.FACTORY_INCUBATOR_REPO,
	},
	log,
);
app.addHook("onClose", async () => {
	await engine.stop();
	await handle.close();
});

await app.listen({ port: config.API_PORT, host: config.API_HOST });
