import { verifyPassword } from "./password.ts";
import { verifyTotp } from "./totp.ts";

export interface CredentialPolicy {
	passwordHash: string;
	totpSecret: string;
	now: () => number;
	/** A code is good once. In memory: a restart inside one 30 s step is not worth a table. */
	lastStep: number;
}

/**
 * Checks both factors every time so the response and its timing do not say which failed.
 * Returns the TOTP step that was used, or null when either factor is wrong or the code is a replay.
 */
export async function checkCredentials(
	policy: CredentialPolicy,
	attempt: { password: string; totpCode: string },
): Promise<number | null> {
	const passwordOk = await verifyPassword({
		password: attempt.password,
		stored: policy.passwordHash,
	});
	const matched = verifyTotp({
		secret: policy.totpSecret,
		code: attempt.totpCode,
		at: new Date(policy.now()),
	});
	const step = matched !== null && matched > policy.lastStep ? matched : null;
	return passwordOk ? step : null;
}
