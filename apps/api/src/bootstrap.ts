import {
	createLogger,
	createSecretResolver,
	envSource,
	fileSource,
	Redactor,
} from "@factory/secrets";
import { type Config, loadConfig } from "./config.ts";

/**
 * Process start for every API entry point: config, secret resolver and logger share one
 * redactor, so anything the resolver hands out is masked in every log line.
 */
export function bootstrap(env: NodeJS.ProcessEnv) {
	const config: Config = loadConfig(env);
	const redactor = new Redactor();
	const resolver = createSecretResolver({
		// A file outside the repo wins over the environment, so a real secret can replace a dev one.
		sources: [
			...(config.FACTORY_SECRETS_FILE ? [fileSource(config.FACTORY_SECRETS_FILE)] : []),
			envSource(env),
		],
		redactor,
	});
	const log = createLogger({
		name: "api",
		redactor,
		level: config.LOG_LEVEL,
		// Defence in depth: the default serialisers omit these, but a later one must not leak them.
		redact: ["req.headers.cookie", "req.headers.authorization", "res.headers['set-cookie']"],
	});
	return { config, secrets: resolver, log };
}
