import { HealthResponse } from "@factory/contracts";
import pino from "pino";
import { z } from "zod";
import { assertSubscriptionEnvironment } from "./subscription-guard.ts";

const log = pino({ name: "worker" });

const Config = z.object({
	FACTORY_API_URL: z.url().default("http://localhost:4000"),
});

try {
	assertSubscriptionEnvironment(process.env);
	const config = Config.parse(process.env);

	const res = await fetch(new URL("/health", config.FACTORY_API_URL));
	const health = HealthResponse.parse(await res.json());
	log.info(
		{ api: config.FACTORY_API_URL, health },
		"worker started; job leasing not implemented yet",
	);
} catch (error) {
	log.fatal({ err: error }, "worker failed to start");
	process.exitCode = 1;
}
