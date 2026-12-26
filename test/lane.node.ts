// Seats in the line of a case's server, held as their sessions' workers hold them.
import {
	BACKGROUND_CONTEXT as context,
	type PiRoamPrincipal,
	type Reference,
	type SessionId,
} from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { caseServer } from "@earendil-works/pi-roam/v1/testing";
import { Seat } from "../contract.ts";

const held: Reference<typeof Seat>[] = [];

/** Puts `command` in the line of `machine`, behind those there. */
export async function wait(session: SessionId, machine: MachineId, seat: string, command: string): Promise<void> {
	const worker = { kind: "worker", session } as unknown as PiRoamPrincipal;
	const client = await caseServer().client(worker, context);
	held.push(await client.get(Seat, { session, machine, seat, command }, context));
}

/** Starts the first command of the line; whether it may. */
export async function start(): Promise<boolean> {
	return held[0]!.start({}, context);
}

/** Ends every command: their workers let go of the seats. */
export async function leave(): Promise<void> {
	for (const seat of held.splice(0)) seat.release();
}
