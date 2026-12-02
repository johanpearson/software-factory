import { HealthResponse } from "@factory/contracts";
import { useEffect, useState } from "react";

type ApiState = { kind: "loading" } | { kind: "ok" } | { kind: "error"; message: string };

export function App() {
	const [api, setApi] = useState<ApiState>({ kind: "loading" });

	useEffect(() => {
		fetch("/api/health")
			.then(async (res) => {
				HealthResponse.parse(await res.json());
				setApi({ kind: "ok" });
			})
			.catch((error: unknown) => setApi({ kind: "error", message: String(error) }));
	}, []);

	return (
		<main>
			<h1>Software Factory</h1>
			<p>
				API: {api.kind === "loading" ? "checking…" : api.kind === "ok" ? "healthy" : api.message}
			</p>
		</main>
	);
}
