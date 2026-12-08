import pg from "pg";
import { inject } from "vitest";

export const ownerUrl = () => inject("ownerUrl");

/** Owner connection for assertions and fault injection. */
export async function ownerClient(): Promise<pg.Client> {
	const client = new pg.Client({ connectionString: ownerUrl() });
	await client.connect();
	return client;
}
