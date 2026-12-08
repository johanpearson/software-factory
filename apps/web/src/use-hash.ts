import { useSyncExternalStore } from "react";

const subscribe = (notify: () => void) => {
	window.addEventListener("hashchange", notify);
	return () => window.removeEventListener("hashchange", notify);
};

export function useHash(): string {
	return useSyncExternalStore(subscribe, () => window.location.hash);
}
