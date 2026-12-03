// Test-only API entry for the Playwright smoke test (apps/web/e2e). It boots a throwaway Postgres,
// the real engine and the real operator login, then seeds one run waiting at an approval.
// The credentials below are public fixtures that protect nothing: the database dies with the process.
import { APP_ROLE, createDb, enableAppRoleLogin, runMigrations } from "@factory/db";
import { WorkflowEngine } from "@factory/engine";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { buildApp } from "../src/app.ts";
import { createOperatorAuth, hashPassword } from "../src/auth/index.ts";

export const E2E_PASSWORD = "e2e fixture passphrase";
// Also written in apps/web/e2e/login.ts, which must not import API internals.
export const E2E_TOTP_SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";

const container = await new PostgreSqlContainer("postgres:17").start();
const ownerUrl = container.getConnectionUri();
await runMigrations(ownerUrl);
await enableAppRoleLogin(ownerUrl, "e2e-app-role-password");
const appUrl = new URL(ownerUrl);
appUrl.username = APP_ROLE;
appUrl.password = "e2e-app-role-password";

const engine = new WorkflowEngine({
	connectionString: appUrl.toString(),
	pollingIntervalSeconds: 0.5,
});
await engine.start();
const handle = createDb(appUrl.toString());

const operator = { type: "operator", id: "operator" } as const;
await engine.registerDefinition(
	{
		key: "e2e.brief",
		version: 1,
		start: "review",
		steps: {
			review: {
				type: "approval",
				kind: "stage_gate",
				risk: "medium",
				requestedAction: "Approve the e2e brief",
				reason: "Seeded for the smoke test",
				next: [
					{ when: { outcome: "approved" }, to: "$succeed" },
					{ when: { outcome: "changes_requested" }, to: "review" },
					{ when: { outcome: "rejected" }, to: "$fail" },
				],
			},
		},
	},
	operator,
);
await engine.startRun({ definitionKey: "e2e.brief" }, operator);

const app = buildApp({
	engine,
	auth: createOperatorAuth({
		handle,
		passwordHash: await hashPassword(E2E_PASSWORD),
		totpSecret: E2E_TOTP_SECRET,
	}),
});
app.addHook("onClose", async () => {
	await engine.stop();
	await handle.close();
	await container.stop();
});
await app.listen({ port: Number(process.env.E2E_API_PORT ?? 4000), host: "127.0.0.1" });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
	process.on(signal, () => void app.close().finally(() => process.exit(0)));
}
