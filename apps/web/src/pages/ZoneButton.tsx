import type { QuietForm } from "./QuietHoursFields.tsx";

export const browserTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Offers the browser's zone when the saved window uses another one. */
export function ZoneButton(props: { quiet: QuietForm; onUse: (timeZone: string) => void }) {
	const browser = browserTimeZone();
	if (!props.quiet.enabled || props.quiet.timeZone === browser) return null;
	return (
		<button type="button" onClick={() => props.onUse(browser)}>
			Use {browser}
		</button>
	);
}
