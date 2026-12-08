import type { Authenticate } from "./types.ts";

/** The first authenticator that recognises the request wins. */
export function firstOf(...authenticators: Authenticate[]): Authenticate {
	return async (request) => {
		for (const authenticate of authenticators) {
			const found = await authenticate(request);
			if (found) return found;
		}
		return null;
	};
}
