import { ZoneButton } from "./ZoneButton.tsx";

/** What the quiet-hours part of the settings form holds. Zod checks it on save. */
export interface QuietForm {
	enabled: boolean;
	start: string;
	end: string;
	timeZone: string;
}

/** The checkbox, the two times and the zone they are read in. */
export function QuietHoursFields(props: { quiet: QuietForm; onChange: (next: QuietForm) => void }) {
	const { quiet, onChange } = props;
	const set = (changes: Partial<QuietForm>) => onChange({ ...quiet, ...changes });
	return (
		<>
			<label>
				<input
					type="checkbox"
					checked={quiet.enabled}
					onChange={(e) => set({ enabled: e.target.checked })}
				/>{" "}
				Quiet hours: start no jobs between
			</label>
			<label>
				Start
				<input
					type="time"
					value={quiet.start}
					disabled={!quiet.enabled}
					onChange={(e) => set({ start: e.target.value })}
				/>
			</label>
			<label>
				End
				<input
					type="time"
					value={quiet.end}
					disabled={!quiet.enabled}
					onChange={(e) => set({ end: e.target.value })}
				/>
			</label>
			<p>
				Times are in {quiet.timeZone}. An end before the start runs past midnight.{" "}
				<ZoneButton quiet={quiet} onUse={(timeZone) => set({ timeZone })} />
			</p>
		</>
	);
}
