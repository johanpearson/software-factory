import { SessionView } from "@factory/contracts";
import { useEffect, useState } from "react";
import { z } from "zod";
import { ApiError, apiGet, apiPost, forgetSession, rememberSession } from "./api.ts";
import { Approvals } from "./pages/Approvals.tsx";
import { IdeaDetail } from "./pages/IdeaDetail.tsx";
import { Ideas } from "./pages/Ideas.tsx";
import { Login } from "./pages/Login.tsx";
import { Overview } from "./pages/Overview.tsx";
import { RunDetail } from "./pages/RunDetail.tsx";
import { Runs } from "./pages/Runs.tsx";
import { Usage } from "./pages/Usage.tsx";
import { parseRoute, useHash } from "./route.ts";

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

function Shell({ onLogout }: { onLogout: () => void }) {
	const route = parseRoute(useHash());

	async function logout() {
		await apiPost("/auth/logout", z.undefined());
		onLogout();
	}

	return (
		<>
			<header>
				<strong>Software Factory</strong>
				<nav>
					<a href="#/overview">Overview</a> <a href="#/ideas">Ideas</a> <a href="#/runs">Runs</a>{" "}
					<a href="#/approvals">Approvals</a> <a href="#/usage">Usage</a>
				</nav>
				<button type="button" onClick={logout}>
					Sign out
				</button>
			</header>
			<main>
				{route.kind === "overview" && <Overview />}
				{route.kind === "ideas" && <Ideas />}
				{route.kind === "idea" && <IdeaDetail id={route.id} />}
				{route.kind === "runs" && <Runs />}
				{route.kind === "run" && <RunDetail id={route.id} />}
				{route.kind === "approvals" && <Approvals />}
				{route.kind === "usage" && <Usage />}
				{route.kind === "not_found" && <p>Page not found.</p>}
			</main>
		</>
	);
}
