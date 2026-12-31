import {
	type Admission,
	type Admit,
	allow,
	arr,
	bool,
	type Context,
	constant,
	defineFacet,
	deny,
	EpochMs,
	epochNow,
	map,
	method,
	obj,
	opt,
	type PiRoamPrincipal,
	type Presence,
	SessionId,
	type Static,
	sleep,
	type TickName,
} from "@earendil-works/pi-roam/v1";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import { callerKey, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { LANE_SWITCHES, Lane, LaneTools, Named, Seat, SeatAgent, SeatCommand, SeatId, SeatRow } from "./contract.ts";
import { lanePlugin } from "./plugin.ts";
import { serveHeavy } from "./src/heavy.ts";

const Switches = lanePlugin.thingValue(LaneTools, "switches", switchesValue(LANE_SWITCHES));

/**
 * How long a load of this part leaves a command that ran before it to say so (`whileRunning`): until then none starts.
 * Needed where `Marks` start anew: after an update from a version that did not keep them.
 */
const RECLAIM_MS = 5000;

/** A worker chooses its seat's id, so only its session's id makes it one seat. */
const SeatKey = obj({ session: SessionId, seat: SeatId });
type SeatKey = Static<typeof SeatKey>;
const keyOf = ({ session, seat }: SeatKey) => `${session}/${seat}`;

/** The lines of all machines, from who holds a `Seat` now. Marks of a seat no longer held mean nothing. */
const Line = lanePlugin.local("line", {
	version: 2,
	params: {},
	members: {
		seats: arr(SeatRow),
		start: method(SeatKey, bool()),
		stop: method(SeatKey),
	},
});

const Mark = obj({ startedAt: opt(EpochMs), stopped: opt(bool()) });
/** By `keyOf`. In memory, which a reload of this part leaves as it is. */
const Marks = lanePlugin.document("marks", {
	version: 1,
	schema: obj({ marks: map(Mark) }),
	initial: () => ({ marks: {} }),
});
type Marks = Readonly<Record<string, Static<typeof Mark>>>;

/** Each machine's line: the command that runs, then the others as they came; no one's turn while `reclaiming`. */
export function lineOf(
	references: readonly Presence<typeof Seat, PiRoamPrincipal>[],
	marks: Marks,
	reclaiming: boolean,
): SeatRow[] {
	const ahead = new Map<string, number>();
	const seats = references.map(({ params }) => ({ ...params, ...marks[keyOf(params)] }));
	const running = seats.filter(({ startedAt }) => startedAt !== undefined);
	const waiting = seats.filter(({ startedAt }) => startedAt === undefined);
	return [...running, ...waiting].map(({ seat, session, machine, startedAt, stopped }) => {
		const before = ahead.get(machine) ?? 0;
		ahead.set(machine, before + 1);
		return {
			seat,
			session,
			machine,
			ahead: reclaiming && startedAt === undefined ? Math.max(before, 1) : before,
			stopped: stopped === true,
			...(startedAt === undefined ? {} : { startedAt }),
		};
	});
}

const ADMITTED: Admission<Record<string, never>> = allow({});

const ownWorker: Admit<typeof Seat | typeof Named, PiRoamPrincipal> = ({ session }, principal) =>
	constant(
		principal.kind === "worker" && principal.session === session
			? ADMITTED
			: deny("lane: a session's own worker only"),
	);

const COMMAND_TICKS: readonly TickName<typeof SeatCommand>[] = ["read", "stop"];

const bySession: Admit<typeof SeatCommand, PiRoamPrincipal> = ({ session }, principal, self) => {
	if (principal.kind !== "person") return constant(deny("lane: people only"));
	const { answer } = self.get(SessionAccess, { session, callerKey: callerKey(principal) });
	return self.derive([answer], ([given]) =>
		given === null
			? deny("lane: no access to this session")
			: allow({ granted: COMMAND_TICKS.filter((tick) => given.ticks.includes(tick)) }),
	);
};

export const byReader: Admit<typeof SeatAgent, PiRoamPrincipal> = ({ session }, principal, self) => {
	if (principal.kind !== "person") return constant(deny("lane: people only"));
	const { answer } = self.get(SessionAccess, { session, callerKey: callerKey(principal) });
	return self.derive([answer], ([given]) =>
		given === null
			? deny("lane: no access to this session")
			: allow({ granted: given.ticks.includes("read") ? (["read"] as const) : [] }),
	);
};

export default defineFacet((host) => {
	serveToolSwitches(host, LaneTools, LANE_SWITCHES, Switches);
	serveHeavy(host);

	host.serve(Line, (_params, self) => {
		const marks = self.document(Marks);
		const reclaiming = self.writable(true);
		self.onLive(async (ctx) => {
			await sleep(RECLAIM_MS, ctx);
			reclaiming.set(false);
		});
		const references = host.references(Seat);
		const seats = self.derive([references, marks, reclaiming], ([held, { marks: now }, waits]) =>
			lineOf(held, now, waits),
		);
		/** Changes the marks after `act` saw the line they give, one change at a time. */
		const change = <A>(
			act: (rows: SeatRow[], mark: (seat: SeatKey, change: Marks[string]) => void) => A,
			ctx: Context,
		) =>
			self.tx(async (tx) => {
				const draft = await tx.draft(marks);
				const rows = lineOf(references.value, draft.marks, reclaiming.value);
				return act(rows, (seat, change) => {
					const held = new Set(rows.map(keyOf));
					for (const each of Object.keys(draft.marks)) if (!held.has(each)) delete draft.marks[each];
					const key = keyOf(seat);
					draft.marks[key] = { ...draft.marks[key], ...change };
				});
			}, ctx);
		const rowOf = (rows: readonly SeatRow[], key: SeatKey) => rows.find((row) => keyOf(row) === keyOf(key));
		return {
			seats,
			start: (seat, ctx) =>
				change((rows, mark) => {
					const row = rowOf(rows, seat);
					if (row === undefined || row.stopped) return false;
					if (row.startedAt !== undefined) return true;
					if (rows.some(({ machine, startedAt }) => machine === row.machine && startedAt !== undefined))
						return false;
					mark(seat, { startedAt: epochNow() });
					return true;
				}, ctx),
			stop: (seat, ctx) =>
				change((rows, mark) => {
					if (rowOf(rows, seat) !== undefined) mark(seat, { stopped: true });
					return null;
				}, ctx),
		};
	});

	host.serve(
		Seat,
		({ session, seat }, _principal, _admitted, self) => {
			const line = self.get(Line, {});
			return {
				turn: self.derive([line.seats], ([seats]) => {
					const row = seats.find((each) => each.seat === seat && each.session === session);
					// Not listed yet: not its turn.
					return {
						ahead: row?.ahead ?? 1,
						started: row?.startedAt !== undefined,
						stopped: row?.stopped === true,
					};
				}),
				start: (_args, ctx) => line.start({ session, seat }, ctx),
			};
		},
		{ admit: ownWorker },
	);

	host.serve(Lane, (_params, _principal, _admitted, self) => ({ seats: self.get(Line, {}).seats }), {
		admit: (_params, principal) => constant(principal.kind === "person" ? ADMITTED : deny("lane: people only")),
	});

	host.serve(Named, () => ({}), { admit: ownWorker });

	host.serve(
		SeatAgent,
		({ session, seat }, _principal, _admitted, self) => ({
			agent: () =>
				self.derive(
					[host.references(Named)],
					([now]) =>
						now.find(({ params }) => params.seat === seat && params.session === session)?.params.agent ?? "",
				),
		}),
		{ admit: byReader },
	);

	host.serve(
		SeatCommand,
		({ session, seat }, _principal, _admitted, self) => {
			const line = self.get(Line, {});
			const mine = (references: readonly Presence<typeof Seat, PiRoamPrincipal>[]) =>
				references.find(({ params }) => params.seat === seat && params.session === session);
			const references = host.references(Seat);
			return {
				command: () => self.derive([references], ([now]) => mine(now)?.params.command ?? ""),
				end: async (_args, ctx) =>
					mine(references.value) === undefined ? null : line.stop({ session, seat }, ctx),
			};
		},
		{ admit: bySession },
	);
});
