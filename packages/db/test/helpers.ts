import { randomBytes } from "node:crypto";
import pg from "pg";
import { inject } from "vitest";
import { APP_ROLE, enableAppRoleLogin } from "../src/migrate.ts";

export const ownerUrl = () => inject("ownerUrl");

export async function connect(url: string): Promise<pg.Client> {
	const client = new pg.Client({ connectionString: url });
	await client.connect();
	return client;
}

/** Enables the app role's login with a throwaway password and returns its connection URL. */
export async function appRoleUrl(): Promise<string> {
	const password = randomBytes(18).toString("base64url");
	await enableAppRoleLogin(ownerUrl(), password);
	const url = new URL(ownerUrl());
	url.username = APP_ROLE;
	url.password = password;
	return url.toString();
}

export async function pgErrorCode(promise: Promise<unknown>): Promise<string | undefined> {
	try {
		await promise;
	} catch (error) {
		return (error as { code?: string }).code;
	}
	throw new Error("expected the statement to fail");
}
