import { PostgreSqlContainer } from "@testcontainers/postgresql";
import type { TestProject } from "vitest/node";
import { runMigrations } from "../src/migrate.ts";

declare module "vitest" {
	export interface ProvidedContext {
		ownerUrl: string;
	}
}

// One real Postgres per test run, same major version as docker-compose.yml.
export default async function setup(project: TestProject) {
	const container = await new PostgreSqlContainer("postgres:17").start();
	const ownerUrl = container.getConnectionUri();
	await runMigrations(ownerUrl);
	project.provide("ownerUrl", ownerUrl);
	return async () => {
		await container.stop();
	};
}
