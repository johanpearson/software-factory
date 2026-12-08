export function Time({ iso }: { iso: string }) {
	return <time dateTime={iso}>{new Date(iso).toLocaleString()}</time>;
}
