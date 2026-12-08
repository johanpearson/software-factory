import { SessionView } from "@factory/contracts";
import { useEffect, useState } from "react";
import { ApiError, apiGet, forgetSession, rememberSession } from "./api.ts";
import { Login } from "./pages/Login.tsx";
import { Shell } from "./Shell.tsx";

// "checking" until the first answer; "unavailable" when the API did not answer with a 401 or a session.
type Session = SessionView | null | "checking" | "unavailable";

export function App() {
	const [session, setSession] = useState<Session>("checking");

	useEffect(() => {
		apiGet("/auth/session", SessionView).then(
			(s) => setSession(rememberSession(s)),
			(e: unknown) => {
				// Only a 401 means "not signed in"; anything else is the API being down.
				setSession(e instanceof ApiError && e.status === 401 ? null : "unavailable");
			},
		);
	}, []);

	if (session === "checking") return <p>Loading…</p>;
	if (session === "unavailable") return <p role="alert">The API is not reachable.</p>;
	if (session === null) return <Login onLogin={setSession} />;
	return (
		<Shell
			onLogout={() => {
				forgetSession();
				setSession(null);
			}}
		/>
	);
}
