import type { DefinitionSummary } from "@factory/contracts";
import { Time } from "./Time.tsx";

const BLOCKER_TEXT = {
	used_by_runs: "Used by runs",
	newest_of_factory_workflow: "Newest version, kept so the factory can start it",
} as const;

/** Retired, why it cannot be retired, or the button that retires it. */
export function DefinitionStatus({
	definition: d,
	onRetire,
}: {
	definition: DefinitionSummary;
	onRetire: (id: string) => void;
}) {
	if (d.retiredAt) {
		return (
			<>
				Retired <Time iso={d.retiredAt} />
			</>
		);
	}
	if (d.retireBlocker) return <>{BLOCKER_TEXT[d.retireBlocker]}</>;
	return (
		<button type="button" onClick={() => onRetire(d.id)}>
			Retire
		</button>
	);
}
