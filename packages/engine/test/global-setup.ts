import { randomBytes } from "node:crypto";
import { APP_ROLE, enableAppRoleLogin, runMigrations } from "@factory/db";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import type { TestProject } from "vitest/node";

declare module "vitest" {
	export interface ProvidedContext {
		ownerUrl: string;
		appUrl: string;
	}
}

// One real Postgres per test run, same major version as docker-compose.yml.
export default async function setup(project: TestProject) {
	const container = await new PostgreSqlContainer("postgres:17").start();
	const ownerUrl = container.getConnectionUri();
	await runMigrations(ownerUrl);
	project.provide("ownerUrl", ownerUrl);
	// Set once here: test files run in parallel, and a new password per file would break the
	// other files' connection pools.
	const password = randomBytes(18).toString("base64url");
	await enableAppRoleLogin(ownerUrl, password);
	const appUrl = new URL(ownerUrl);
	appUrl.username = APP_ROLE;
	appUrl.password = password;
	project.provide("appUrl", appUrl.toString());
	return async () => {
		await container.stop();
	};
}
