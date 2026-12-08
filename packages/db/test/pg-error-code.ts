export async function pgErrorCode(promise: Promise<unknown>): Promise<string | undefined> {
	try {
		await promise;
	} catch (error) {
		return (error as { code?: string }).code;
	}
	throw new Error("expected the statement to fail");
}
