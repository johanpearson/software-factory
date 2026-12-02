import { buildApp } from "./app.ts";
import { loadConfig } from "./config.ts";

const config = loadConfig(process.env);
const app = buildApp();

await app.listen({ port: config.API_PORT, host: config.API_HOST });
