// Seats in the line of a case's server, held as their sessions' workers hold them.
import {
	BACKGROUND_CONTEXT as context,
	type PiRoamPrincipal,
	type Reference,
	type SessionId,
	until,
} from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { caseServer } from "@earendil-works/pi-roam/v1/testing";
import { Named, Seat } from "../contract.ts";

const held: Reference<typeof Seat>[] = [];
const names: Reference<typeof Named>[] = [];

/** Puts `command` in the line of `machine`, behind those there; `agent`: the subagent that runs it. */
export async function wait(
	session: SessionId,
	machine: MachineId,
	seat: string,
	command: string,
	agent?: string,
): Promise<void> {
	const worker = { kind: "worker", session } as unknown as PiRoamPrincipal;
	const client = await caseServer().client(worker, context);
	held.push(await client.get(Seat, { session, machine, seat, command }, context));
	if (agent !== undefined) names.push(await client.get(Named, { session, seat, agent }, context));
}

/** Starts the first command of the line; whether it may. */
export async function start(): Promise<boolean> {
	return held[0]!.start({}, context);
}

/** Has every command go as a real one does once a person stops it. */
export async function obey(): Promise<void> {
	for (const seat of held)
		void until(seat.turn, ({ stopped }) => stopped, context).then(
			() => {
				if (held.includes(seat)) held.splice(held.indexOf(seat), 1);
				seat.release();
			},
			() => {},
		);
}

/** Ends the first command of the line by itself. */
export async function first(): Promise<void> {
	held.shift()?.release();
}

/** Ends every command: their workers let go of the seats. */
export async function leave(): Promise<void> {
	for (const seat of [...held.splice(0), ...names.splice(0)]) seat.release();
}
