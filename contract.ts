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
	opt,
	Server,
	SessionId,
	type Static,
	str,
} from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { lanePlugin } from "./plugin.ts";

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
