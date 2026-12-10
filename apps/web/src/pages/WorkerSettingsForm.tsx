import { MAX_WORKER_CONCURRENCY, WorkerSettings } from "@factory/contracts";
import { type FormEvent, useState } from "react";
import { ApiError, apiPost } from "../api.ts";
import { type QuietForm, QuietHoursFields } from "./QuietHoursFields.tsx";
import { browserTimeZone } from "./ZoneButton.tsx";

const SLOTS = Array.from({ length: MAX_WORKER_CONCURRENCY }, (_, i) => i + 1);

/** The saved window, or a daytime one in the browser's zone to start from when there is none. */
function quietFormOf(settings: WorkerSettings): QuietForm {
	const { quietHours } = settings;
	if (!quietHours)
		return { enabled: false, start: "08:00", end: "17:00", timeZone: browserTimeZone() };
	return { enabled: true, ...quietHours };
}

/** The settings the form describes, or the first reason they are invalid. */
function settingsOf(concurrency: number, quiet: QuietForm) {
	const { enabled, ...window } = quiet;
	return WorkerSettings.safeParse({ concurrency, quietHours: enabled ? window : null });
}

async function saveSettings(settings: WorkerSettings): Promise<string> {
	try {
		await apiPost("/settings/worker", WorkerSettings, settings);
		return "Saved. The next lease uses these settings.";
	} catch (err) {
		return err instanceof ApiError ? err.message : "Could not save the settings.";
	}
}

export function WorkerSettingsForm(props: { settings: WorkerSettings; onSaved: () => void }) {
	const [concurrency, setConcurrency] = useState(props.settings.concurrency);
	const [quiet, setQuiet] = useState(() => quietFormOf(props.settings));
	const [message, setMessage] = useState<string | null>(null);

	async function save(e: FormEvent) {
		e.preventDefault();
		const parsed = settingsOf(concurrency, quiet);
		if (!parsed.success)
			return setMessage(parsed.error.issues[0]?.message ?? "Check the settings.");
		setMessage(await saveSettings(parsed.data));
		props.onSaved();
	}

	return (
		<form onSubmit={save} aria-label="Worker settings">
			<p>
				Background jobs share your Pro limits with your own Claude sessions. These settings decide
				how many jobs may run at once and when none may start. Jobs already running finish.
			</p>
			<label>
				Jobs at once
				<select value={concurrency} onChange={(e) => setConcurrency(Number(e.target.value))}>
					{SLOTS.map((n) => (
						<option key={n} value={n}>
							{n}
						</option>
					))}
				</select>
			</label>
			<QuietHoursFields quiet={quiet} onChange={setQuiet} />
			{message && <p role="alert">{message}</p>}
			<button type="submit">Save settings</button>
		</form>
	);
}
