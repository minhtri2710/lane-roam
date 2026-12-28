/** Longer than the pause within a double press. */
const REST_MS = 800;
/** A list that goes on moving keeps an X from working no longer than this. */
const REST_MAX_MS = 1000;

/**
 * Which presses on an X count. The list moves up when a command goes, so the second half of a double press would stop
 * the next one: after a press no other X works for a moment, nor does an X that just came or moved.
 */
export function presses() {
	let last: { readonly row: string; readonly at: number } | undefined;
	let rows = new Map<string, { readonly top: number; readonly since: number; readonly until: number }>();
	return {
		/** Says where each row's X stands `now`. */
		placed(tops: ReadonlyMap<string, number>, now: number): void {
			rows = new Map(
				[...tops].map(([row, top]) => {
					const before = rows.get(row);
					if (before?.top === top) return [row, before];
					const since = before !== undefined && now < before.until ? before.since : now;
					return [row, { top, since, until: Math.min(now + REST_MS, since + REST_MAX_MS) }];
				}),
			);
		},
		/** Whether a press on `row`'s X counts. */
		takes(row: string, now: number): boolean {
			if (last !== undefined && last.row !== row && now - last.at < REST_MS) return false;
			if (now < (rows.get(row)?.until ?? 0)) return false;
			last = { row, at: now };
			return true;
		},
	};
}
