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
	until,
} from "@earendil-works/pi-roam/v1";
import { MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import { callerKey, OneThing, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import {
	LANE_SWITCHES,
	Lane,
	LaneTools,
	Named,
	Seat,
	SeatAgent,
	SeatCommand,
	SeatId,
	SeatOver,
	SeatRow,
} from "./contract.ts";
import { lanePlugin } from "./plugin.ts";
import { serveHeavy } from "./src/heavy.ts";
import { servePassed } from "./src/passed.ts";

const Switches = lanePlugin.thingValue(LaneTools, "switches", switchesValue(LANE_SWITCHES));

/**
 * How long a load of this part leaves a command that ran before it to say so (`whileRunning`): until then none starts.
 * Needed where `Marks` start anew: after an update from a version that did not keep them.
 */
const RECLAIM_MS = 5000;

/**
 * How long a command on another machine may outlive its seat. Pi's daemon there (pi-env) kills what it started once it
 * heard nothing from the worker for 30 seconds, by its own clock; the rest is for its checks and a slow link.
 */
const OUTLIVES_MS = 45_000;
/** How often the server looks which seats of such commands are gone. */
const LOOK_MS = 1000;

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
		over: method(SeatKey),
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

/**
 * The commands that may run on other machines, by `keyOf`: each from its start until its seat went and it was `over` (gave
 * an exit code), or `OUTLIVES_MS` after that. `settled`: none is left of a Pi that ran before. In memory, as `Marks`.
 */
const Runs = obj({ settled: bool(), runs: map(obj({ machine: MachineId, over: bool() })) });
const Remote = lanePlugin.document("remote", {
	version: 1,
	schema: Runs,
	initial: () => ({ settled: false, runs: {} }),
});

type Runs = Static<typeof Runs>["runs"];
/** Whether a command besides the one of `seat` may run on `machine`. */
const othersRun = (runs: Runs, machine: MachineId, seat: string) =>
	Object.entries(runs).some(([key, run]) => run.machine === machine && !run.over && key !== seat);

/**
 * Each machine's line: the command that runs, then the others as they came; no one's turn while `reclaiming`, nor while a
 * command without a seat may still run there (`mayRun`).
 */
export function lineOf(
	references: readonly Presence<typeof Seat, PiRoamPrincipal>[],
	marks: Marks,
	reclaiming: boolean,
	mayRun: (machine: MachineId, besides: string) => boolean = () => false,
): SeatRow[] {
	const ahead = new Map<string, number>();
	const seats = references.map(({ params }) => ({ ...params, ...marks[keyOf(params)] }));
	const running = seats.filter(({ startedAt }) => startedAt !== undefined);
	const waiting = seats.filter(({ startedAt }) => startedAt === undefined);
	return [...running, ...waiting].map(({ seat, session, machine, startedAt, stopped }) => {
		const before = ahead.get(machine) ?? 0;
		ahead.set(machine, before + 1);
		const waits = startedAt === undefined && (reclaiming || mayRun(machine, keyOf({ session, seat })));
		return {
			seat,
			session,
			machine,
			ahead: waits ? Math.max(before, 1) : before,
			stopped: stopped === true,
			...(startedAt === undefined ? {} : { startedAt }),
		};
	});
}

const ADMITTED: Admission<Record<string, never>> = allow({});

const ownWorker: Admit<typeof Seat | typeof Named | typeof SeatOver, PiRoamPrincipal> = ({ session }, principal) =>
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
	servePassed(host);

	host.serve(Line, (_params, self) => {
		const marks = self.document(Marks);
		const reclaiming = self.writable(true);
		self.onLive(async (ctx) => {
			await sleep(RECLAIM_MS, ctx);
			reclaiming.set(false);
		});
		const references = host.references(Seat);
		const remote = self.document(Remote);
		const { thing: device } = self.get(OneThing, { kind: ThisDevice.name });
		const mayRun =
			({ settled, runs }: Static<typeof Runs>, here: string) =>
			(machine: MachineId, besides: string) =>
				machine !== here && (!settled || othersRun(runs, machine, besides));
		self.onLive(async (ctx) => {
			if (remote.value.settled) return;
			await sleep(OUTLIVES_MS, ctx);
			await self.tx(async (tx) => {
				(await tx.draft(remote)).settled = true;
			}, ctx);
		});
		const active = self.derive(
			[remote, references],
			([{ settled, runs }, held]) => !settled || held.length > 0 || Object.keys(runs).length > 0,
		);
		self.onLive(async (ctx) => {
			/** Since when each has no seat, by this process's clock, which never goes back. */
			const gone = new Map<string, number>();
			for (;;) {
				await until(active, (is) => is, ctx);
				const held = new Set(references.value.map(({ params }) => keyOf(params)));
				// Started before this document knew of them (by an older version of the plugin), or back after a long loss.
				const unknown = lineOf(references.value, marks.value.marks, false).filter(
					(row) =>
						row.startedAt !== undefined &&
						row.machine !== device.value &&
						remote.value.runs[keyOf(row)] === undefined,
				);
				if (unknown.length > 0)
					await self.tx(async (tx) => {
						const { runs } = await tx.draft(remote);
						for (const row of unknown) runs[keyOf(row)] = { machine: row.machine, over: false };
					}, ctx);
				const now = performance.now();
				const { runs } = remote.value;
				for (const key of [...gone.keys(), ...Object.keys(runs)]) {
					if (held.has(key) || runs[key] === undefined) gone.delete(key);
					else if (!gone.has(key)) gone.set(key, now);
				}
				const ended = [...gone.keys()].filter((key) => runs[key]?.over || now - gone.get(key)! >= OUTLIVES_MS);
				if (ended.length > 0)
					await self.tx(async (tx) => {
						const draft = await tx.draft(remote);
						for (const key of ended) delete draft.runs[key];
					}, ctx);
				await sleep(LOOK_MS, ctx);
			}
		});
		const seats = self.derive(
			[references, marks, reclaiming, remote, device],
			([held, { marks: now }, waits, away, here]) => lineOf(held, now, waits, mayRun(away, here)),
		);
		/** Changes the marks after `act` saw the line they give, one change at a time. */
		const change = <A>(
			act: (
				rows: SeatRow[],
				mark: (seat: SeatKey, change: Marks[string]) => void,
				runs: Record<string, Runs[string]>,
			) => A,
			ctx: Context,
		) =>
			self.tx(async (tx) => {
				const draft = await tx.draft(marks);
				const { runs } = await tx.draft(remote);
				const rows = lineOf(references.value, draft.marks, reclaiming.value);
				return act(
					rows,
					(seat, change) => {
						const held = new Set(rows.map(keyOf));
						for (const each of Object.keys(draft.marks)) if (!held.has(each)) delete draft.marks[each];
						const key = keyOf(seat);
						draft.marks[key] = { ...draft.marks[key], ...change };
					},
					runs,
				);
			}, ctx);
		const rowOf = (rows: readonly SeatRow[], key: SeatKey) => rows.find((row) => keyOf(row) === keyOf(key));
		return {
			seats,
			start: (seat, ctx) =>
				change((rows, mark, runs) => {
					const row = rowOf(rows, seat);
					if (row === undefined || row.stopped) return false;
					if (row.startedAt !== undefined) return true;
					if (rows.some(({ machine, startedAt }) => machine === row.machine && startedAt !== undefined))
						return false;
					const isRemote = row.machine !== device.value;
					if (isRemote && othersRun(runs, row.machine, keyOf(seat))) return false;
					if (isRemote) runs[keyOf(seat)] = { machine: row.machine, over: false };
					mark(seat, { startedAt: epochNow() });
					return true;
				}, ctx),
			stop: (seat, ctx) =>
				change((rows, mark) => {
					if (rowOf(rows, seat) !== undefined) mark(seat, { stopped: true });
					return null;
				}, ctx),
			over: (seat, ctx) =>
				change((_rows, _mark, runs) => {
					const run = runs[keyOf(seat)];
					if (run !== undefined) run.over = true;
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
		SeatOver,
		({ session, seat }, _principal, _admitted, self) => {
			const line = self.get(Line, {});
			return { over: (_args, ctx) => line.over({ session, seat }, ctx) };
		},
		{ admit: ownWorker },
	);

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
