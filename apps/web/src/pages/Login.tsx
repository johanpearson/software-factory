import { LoginRequest, SessionView } from "@factory/contracts";
import { type FormEvent, useState } from "react";
import { ApiError, apiPost, rememberSession } from "../api.ts";

export function Login({ onLogin }: { onLogin: (session: SessionView) => void }) {
	const [password, setPassword] = useState("");
	const [totpCode, setTotpCode] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	async function submit(event: FormEvent) {
		event.preventDefault();
		const body = LoginRequest.safeParse({ password, totpCode });
		if (!body.success) {
			setError("Enter your password and the 6-digit code.");
			return;
		}
		setBusy(true);
		setError(null);
		try {
			onLogin(rememberSession(await apiPost("/auth/login", SessionView, body.data)));
		} catch (e) {
			setError(
				e instanceof ApiError && e.status === 429
					? "Too many failed attempts. Wait a few minutes."
					: e instanceof ApiError && e.status === 401
						? "Wrong password or code."
						: "Login failed.",
			);
			setBusy(false);
		}
	}

	return (
		<main className="narrow">
			<h1>Software Factory</h1>
			<form onSubmit={submit}>
				<label>
					Password
					<input
						type="password"
						autoComplete="current-password"
						value={password}
						onChange={(e) => setPassword(e.target.value)}
					/>
				</label>
				<label>
					Authenticator code
					<input
						inputMode="numeric"
						autoComplete="one-time-code"
						value={totpCode}
						onChange={(e) => setTotpCode(e.target.value)}
					/>
				</label>
				{error && <p role="alert">{error}</p>}
				<button type="submit" disabled={busy}>
					Sign in
				</button>
			</form>
		</main>
	);
}
