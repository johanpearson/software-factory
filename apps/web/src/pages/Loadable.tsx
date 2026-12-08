import type { ReactNode } from "react";
import { ApiError } from "../api.ts";
import type { Resource } from "../resource.ts";

export function Loadable<T>({
	state,
	children,
}: {
	state: Resource<T>;
	children: (data: T) => ReactNode;
}) {
	if (state.kind === "loading") return <p>Loading…</p>;
	if (state.kind === "error") {
		return (
			<p role="alert">
				{state.error instanceof ApiError ? state.error.message : "Could not load this page."}
			</p>
		);
	}
	return <>{children(state.data)}</>;
}
