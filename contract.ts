// The heavy lane: at most one heavy command at a time per machine. A session's worker holds a `Seat` for as long as its
// command waits and runs. The line is the list of who holds seats (Chord's presence), so nothing is stored that could
// stay behind: a seat goes when its call ends, and with its worker, however that ends.
import {
	agentTool,
	arr,
	bool,
	EpochMs,
	int,
	method,
	obj,
	oneOf,
	opt,
	Server,
	SessionId,
	type Static,
	str,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { lanePlugin } from "./plugin.ts";
import { DEFAULTS } from "./src/suites.ts";

export { messages } from "./messages.ts";

export const LANE_SWITCHES = ["run"] as const;
export const LaneTools = lanePlugin.thing("tools", toolSwitches(LANE_SWITCHES, "Heavy lane"));
export const RUN_TOOL = agentTool(LaneTools.name, "run");

/** How much of a command people are shown. */
export const COMMAND_SHOWN = 500;
export const SeatId = str({ min: 1, max: 64 });

/** A command's place in the line of its machine, held by its session's own worker. */
export const Seat = lanePlugin.remote("seat", {
	version: 1,
	params: { session: SessionId, machine: MachineId, seat: SeatId, command: str({ max: COMMAND_SHOWN }) },
	hostAddress: () => Server(),
	admission: obj({}),
	/** `ahead`: how many go first (0: its turn); `stopped`: a person stopped it. */
	state: { turn: obj({ ahead: int(), started: bool(), stopped: bool() }) },
	methods: {
		/** Says that the command starts now; answers false, and nothing may run, while another one runs. */
		start: method(obj({}), bool()),
	},
});

export const SeatRow = obj({
	seat: SeatId,
	session: SessionId,
	machine: MachineId,
	ahead: int(),
	stopped: bool(),
	startedAt: opt(EpochMs),
});
export type SeatRow = Static<typeof SeatRow>;

/** Every machine's line, for people. What a seat runs is not in it: that is its session's (`SeatCommand`). */
export const Lane = lanePlugin.remote("lane", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { seats: arr(SeatRow) },
});

/**
 * The subagent a seat is for, held beside it by the same worker. Not a part of `Seat`: a change of that contract would
 * take the place of a command that runs while the plugin is updated.
 */
export const Named = lanePlugin.remote("named", {
	version: 1,
	params: { session: SessionId, seat: SeatId, agent: str({ max: 200 }) },
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
});

/** The name in `Named`, for those who may read the session; empty for the session's own agent. */
export const SeatAgent = lanePlugin.remote("seat-agent", {
	version: 1,
	params: { session: SessionId, seat: SeatId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: { agent: str() },
	ticks: { read: { gives: ["agent"] } },
});

/**
 * Where a seat's worker says that its command gave an exit code. Beside `Seat` for the reason `Named` is; without it, on
 * another machine, the command counts as one that may still run.
 */
export const SeatOver = lanePlugin.remote("seat-over", {
	version: 1,
	params: { session: SessionId, seat: SeatId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: { over: method(obj({})) },
});

/** What a seat runs, for those who may read its session; those who may stop the session may stop it. */
export const SeatCommand = lanePlugin.remote("seat-command", {
	version: 1,
	params: { session: SessionId, seat: SeatId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: { command: str() },
	methods: { end: method(obj({})) },
	ticks: { read: { gives: ["command"] }, stop: { gives: ["end"] } },
});

/** Commands that agents may only run in the lane, each by the words it starts with: "npm test". */
export const Commands = arr(str({ min: 1, max: 200 }), { max: 50 });

export const DefaultId = oneOf(...DEFAULTS);
const Off = arr(DefaultId, { max: DEFAULTS.length });

/**
 * A project's heavy commands, none until a person sets some, and the defaults a person turned `off` there. For the people
 * there; no agent is let in.
 */
export const HeavyCommands = lanePlugin.remote("heavy-commands", {
	version: 2,
	params: { project: WorkspaceId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: { commands: Commands, off: Off },
	methods: {
		set: method(obj({ commands: Commands })),
		turn: method(obj({ id: DefaultId, on: bool() })),
	},
	ticks: { edit: { gives: ["set", "turn"] } },
});

/** What is heavy where a session is, for its own worker: as the nearest project above it says. */
export const Here = obj({ commands: Commands, off: Off });
export const HeavyHere = lanePlugin.remote("heavy-here", {
	version: 2,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: { now: method(obj({}), Here) },
});

export const PassKey = str({ min: 64, max: 64 });
/** When a command that passed ended, and how long it ran. */
export const Pass = obj({ at: EpochMs, seconds: int() });
/** One, or none. */
export const Kept = arr(Pass, { max: 1 });

/** `task`: which command in which folder and on which machine; `key`: what it runs on. */
export const PassOf = obj({ task: PassKey, key: PassKey });

/** The commands that passed, by what they ran on, for a session's own worker. */
export const Passed = lanePlugin.remote("passed", {
	version: 1,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		find: method(PassOf, Kept),
		keep: method(obj({ task: PassKey, key: PassKey, pass: Pass })),
		drop: method(obj({ task: PassKey })),
	},
});
