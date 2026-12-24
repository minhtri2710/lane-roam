import {
	type Admission,
	type Admit,
	allow,
	arr,
	bool,
	constant,
	defineFacet,
	deny,
	type EpochMs,
	epochNow,
	method,
	obj,
	type PiRoamPrincipal,
	type Presence,
	type TickName,
} from "@earendil-works/pi-roam/v1";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import { callerKey, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { LANE_SWITCHES, Lane, LaneTools, Seat, SeatCommand, SeatId, SeatRow } from "./contract.ts";
import { lanePlugin } from "./plugin.ts";

const Switches = lanePlugin.thingValue(LaneTools, "switches", switchesValue(LANE_SWITCHES));

/** The lines of all machines, from who holds a `Seat` now. Marks of a seat no longer held mean nothing. */
const Line = lanePlugin.local("line", {
	version: 1,
	params: {},
	members: {
		seats: arr(SeatRow),
		start: method(obj({ seat: SeatId }), bool()),
		stop: method(obj({ seat: SeatId })),
	},
});

type Mark = { readonly startedAt?: EpochMs; readonly stopped?: true };
type Marks = Readonly<Record<string, Mark>>;

/** Each machine's line: the command that runs, then the others as they came. */
export function lineOf(references: readonly Presence<typeof Seat, PiRoamPrincipal>[], marks: Marks): SeatRow[] {
	const ahead = new Map<string, number>();
	const seats = references.map(({ params }) => ({ ...params, ...marks[params.seat] }));
	const running = seats.filter(({ startedAt }) => startedAt !== undefined);
	const waiting = seats.filter(({ startedAt }) => startedAt === undefined);
	return [...running, ...waiting].map(({ seat, session, machine, startedAt, stopped }) => {
		const before = ahead.get(machine) ?? 0;
		ahead.set(machine, before + 1);
		return {
			seat,
			session,
			machine,
			ahead: before,
			stopped: stopped === true,
			...(startedAt === undefined ? {} : { startedAt }),
		};
	});
}

const ADMITTED: Admission<Record<string, never>> = allow({});

const ownWorker: Admit<typeof Seat, PiRoamPrincipal> = ({ session }, principal) =>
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

export default defineFacet((host) => {
	serveToolSwitches(host, LaneTools, LANE_SWITCHES, Switches);

	host.serve(Line, (_params, self) => {
		const marks = self.writable<Marks>({});
		const seats = self.derive([host.references(Seat), marks], ([references, now]) => lineOf(references, now));
		const mark = (seat: string, change: Mark) => {
			const held = new Set(seats.value.map((row) => row.seat));
			const kept = Object.entries(marks.value).filter(([each]) => held.has(each));
			marks.set({ ...Object.fromEntries(kept), [seat]: { ...marks.value[seat], ...change } });
		};
		return {
			seats,
			start: async ({ seat }) => {
				const row = seats.value.find((each) => each.seat === seat);
				if (row === undefined || row.stopped) return false;
				if (row.startedAt !== undefined) return true;
				if (seats.value.some(({ machine, startedAt }) => machine === row.machine && startedAt !== undefined))
					return false;
				mark(seat, { startedAt: epochNow() });
				return true;
			},
			stop: async ({ seat }) => {
				if (seats.value.some((row) => row.seat === seat)) mark(seat, { stopped: true });
				return null;
			},
		};
	});

	host.serve(
		Seat,
		({ seat }, _principal, _admitted, self) => {
			const line = self.get(Line, {});
			return {
				turn: self.derive([line.seats], ([seats]) => {
					const row = seats.find((each) => each.seat === seat);
					// Not listed yet: not its turn.
					return {
						ahead: row?.ahead ?? 1,
						started: row?.startedAt !== undefined,
						stopped: row?.stopped === true,
					};
				}),
				start: (_args, ctx) => line.start({ seat }, ctx),
			};
		},
		{ admit: ownWorker },
	);

	host.serve(Lane, (_params, _principal, _admitted, self) => ({ seats: self.get(Line, {}).seats }), {
		admit: (_params, principal) => constant(principal.kind === "person" ? ADMITTED : deny("lane: people only")),
	});

	host.serve(
		SeatCommand,
		({ session, seat }, _principal, _admitted, self) => {
			const line = self.get(Line, {});
			const mine = (references: readonly Presence<typeof Seat, PiRoamPrincipal>[]) =>
				references.find(({ params }) => params.seat === seat && params.session === session);
			const references = host.references(Seat);
			return {
				command: () => self.derive([references], ([now]) => mine(now)?.params.command ?? ""),
				end: async (_args, ctx) => (mine(references.value) === undefined ? null : line.stop({ seat }, ctx)),
			};
		},
		{ admit: bySession },
	);
});
