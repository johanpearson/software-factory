import { randomBytes } from "node:crypto";
import pg from "pg";
import { inject } from "vitest";
import { APP_ROLE, enableAppRoleLogin } from "../src/migrate.ts";

export const ownerUrl = () => inject("ownerUrl");

/** Connects as the owner role unless given another URL. */
export async function connect(url: string = ownerUrl()): Promise<pg.Client> {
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
