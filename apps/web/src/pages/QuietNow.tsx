import { inQuietHours, type QuietHours } from "@factory/contracts";

/** Says so while the saved quiet hours hold back new jobs. */
export function QuietNow({ quietHours }: { quietHours: QuietHours | null }) {
	if (!quietHours || !inQuietHours(quietHours, new Date())) return null;
	return (
		<p role="status">
			Quiet hours are on now: no job starts until {quietHours.end} ({quietHours.timeZone}).
		</p>
	);
}
