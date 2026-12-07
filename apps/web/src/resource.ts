import { useCallback, useEffect, useState } from "react";

export type Resource<T> =
	| { kind: "loading" }
	| { kind: "ok"; data: T }
	| { kind: "error"; error: unknown };

/** Loads on mount and every `refreshMs` (0 loads once); `reload` refetches now. Keeps old data while refreshing. */
export function useResource<T>(load: () => Promise<T>, refreshMs = 5000) {
	const [state, setState] = useState<Resource<T>>({ kind: "loading" });
	const [tick, setTick] = useState(0);
	const reload = useCallback(() => setTick((n) => n + 1), []);

	// biome-ignore lint/correctness/useExhaustiveDependencies: `tick` is the reload trigger; `load` is a new closure each render.
	useEffect(() => {
		let cancelled = false;
		const run = () =>
			load().then(
				(data) => !cancelled && setState({ kind: "ok", data }),
				(error: unknown) => !cancelled && setState({ kind: "error", error }),
			);
		run();
		const timer = refreshMs > 0 ? setInterval(run, refreshMs) : undefined;
		return () => {
			cancelled = true;
			clearInterval(timer);
		};
	}, [tick, refreshMs]);

	return { state, reload };
}
