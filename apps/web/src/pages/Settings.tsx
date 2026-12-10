import { WorkerSettings } from "@factory/contracts";
import { apiGet } from "../api.ts";
import { useResource } from "../resource.ts";
import { Loadable } from "./Loadable.tsx";
import { QuietNow } from "./QuietNow.tsx";
import { WorkerSettingsForm } from "./WorkerSettingsForm.tsx";

/** Worker concurrency and quiet hours (#55). The API checks both on every lease. */
export function Settings() {
	const { state, reload } = useResource(() => apiGet("/settings/worker", WorkerSettings), 0);
	return (
		<section>
			<h2>Settings</h2>
			<Loadable state={state}>
				{(settings) => (
					<>
						<QuietNow quietHours={settings.quietHours} />
						<WorkerSettingsForm settings={settings} onSaved={reload} />
					</>
				)}
			</Loadable>
		</section>
	);
}
