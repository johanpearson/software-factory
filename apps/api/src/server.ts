import { WorkflowEngine } from "@factory/engine";
import { buildApp } from "./app.ts";
import { loadConfig } from "./config.ts";

const config = loadConfig(process.env);
if (!config.APP_DATABASE_URL) throw new Error("APP_DATABASE_URL is required");

const engine = new WorkflowEngine({ connectionString: config.APP_DATABASE_URL });
await engine.start();

// No actor resolver exists until operator auth (#9) lands, so every domain route answers 401.
const app = buildApp({ engine, resolveActor: () => null });
app.addHook("onClose", () => engine.stop());

await app.listen({ port: config.API_PORT, host: config.API_HOST });
