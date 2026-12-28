import {
	bool,
	type Ctx,
	described,
	forbidden,
	int,
	invalid,
	obj,
	opt,
	type ParamsOf,
	type PiRoamPrincipal,
	type SessionId,
	type Static,
	sleep,
	str,
	until,
	uuidv7,
	withCancel,
} from "@earendil-works/pi-roam/v1";
import { type ConversationKey, conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import { defineTool, type OpenHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { Named, RUN_TOOL, Seat } from "../contract.ts";
import { keptCommand } from "./shown.ts";
import { watched } from "./watched.ts";

const TIMEOUT_S = 3600;
/** Longer than a watcher (`watched`) takes to notice that the last holder's worker was killed. */
const SETTLE_MS = 2000;

/** What the agent's bash answers scripts with. */
const Ran = obj({ output: str(), truncated: bool(), fullOutputPath: opt(str()), exitCode: int() }, { open: true });

/**
 * `harness`: the session's open harness, which knows where a conversation works. `agentOf`: the name of the subagent a
 * conversation is, if it is one.
 */
export function runTool(
	session: () => SessionId,
	harness: () => OpenHarness | undefined,
	agentOf: (conversation: ConversationKey) => string | undefined,
) {
	return defineTool({
		name: RUN_TOOL,
		description:
			"Runs a heavy `command` (a test suite, a build) with your bash once no other agent runs one here on this " +
			"machine: one at a time, in the order asked. Waits for its turn first, however long that takes, so give a " +
			"script that calls it no timeout. Answers what bash answers. Don't put servers or watchers here: they would " +
			"hold the lane.",
		parameters: obj({
			command: described(str({ min: 1 }), "The bash command."),
			timeout: opt(
				described(
					int({ min: 1 }),
					`Seconds the command may run, not counting the wait for its turn (${TIMEOUT_S} when left out).`,
				),
			),
		}),
		structuredOutputSchema: Ran,
		execute: async ({ command, timeout = TIMEOUT_S }, api, context) => {
			const location = await harness()?.location(conversationKey(api.conversationId), context);
			if (location === undefined) throw invalid("args", "You have no machine to run commands on.");
			// The seat is held for this scope: it goes with the call, however it ends, and with this worker.
			return chord(async (ctx) => {
				const mine = { session: session(), seat: uuidv7() };
				const agent = agentOf(conversationKey(api.conversationId));
				// Only shown to people: the command neither waits for it nor fails with it.
				if (agent !== undefined) void ctx.get(Named, { ...mine, agent }).catch(() => {});
				const seat = await seatOf(ctx, {
					...mine,
					machine: location.machine,
					command: keptCommand(command),
				});
				await turnOf(seat, (ahead) => api.details({ ahead }, context), ctx);
				await api.details({ ahead: 0, running: true }, context);
				const run = withCancel(context);
				const watch = withCancel(context);
				let ended: Awaited<ReturnType<typeof whileRunning>> | undefined;
				void chord((inner) => whileRunning(seat, inner), watch.context).then(
					(why) => {
						ended = why;
						run.cancel();
					},
					() => {},
				);
				try {
					// Rejected by the stop, it ends this call, which ends the bash call it left.
					const ran = await api.executeTool("bash", { command: watched(command), timeout }, run.context);
					const result = ran.structuredOutput as Static<typeof Ran> | undefined;
					const answer = {
						output: [{ type: "text" as const, text: result?.output ?? "" }],
						diagnostics: ran.diagnostics,
					};
					return ran.isError || result === undefined
						? { ...answer, isError: true, ...(result === undefined ? {} : { structuredOutput: result }) }
						: { ...answer, structuredOutput: result };
				} catch (error) {
					throw ended === "stopped" ? stoppedByPerson() : ended === "lost" ? lostTurn() : error;
				} finally {
					watch.cancel();
				}
			}, context);
		},
	});
}

const stoppedByPerson = () =>
	forbidden("A person stopped this command in the heavy lane. Don't run it again unless they ask.");

const lostTurn = () =>
	new Error(
		"This command was ended: the heavy lane lost touch with it and gave its turn to another. Run it again to wait for " +
			"a new turn.",
	);

export type HeldSeat = Awaited<ReturnType<typeof seatOf>>;
const seatOf = (ctx: Call, params: ParamsOf<typeof Seat>) => ctx.get(Seat, params);
type Call = Ctx<PiRoamPrincipal>;

/** Waits until it is `seat`'s turn and takes it, telling `tell` how many go first. */
export async function turnOf(seat: HeldSeat, tell: (ahead: number) => Promise<void>, ctx: Call): Promise<void> {
	let turn = seat.turn.value;
	for (;;) {
		const { ahead, stopped } = turn;
		if (stopped) throw stoppedByPerson();
		await tell(ahead);
		if (ahead > 0) turn = await until(seat.turn, (now) => now.stopped || now.ahead !== ahead, ctx);
		else {
			await sleep(SETTLE_MS, ctx);
			if (await seat.start({}, ctx)) return;
			turn = seat.turn.value;
		}
	}
}

/**
 * Resolves once the command must end: a person stopped `seat`, or its turn is `lost` to another. After a reload of the
 * server's part it says again that the command runs.
 */
export async function whileRunning(seat: HeldSeat, ctx: Call): Promise<"stopped" | "lost"> {
	for (let refused = false; ; ) {
		try {
			const { stopped } = await until(seat.turn, (now) => now.stopped || !now.started, ctx);
			if (stopped) return "stopped";
			const runs = await seat.start({}, ctx);
			// Refused once, it may be stopped, or not listed yet.
			if (!runs && refused) return "lost";
			refused = !runs;
		} catch (error) {
			// The call ended; else the link is down for a while, and a stop must still arrive after it.
			if (ctx.abortSignal?.aborted) throw error;
		}
		// `turn` may lag behind the answer: without a timer this would go round and never yield.
		await sleep(SETTLE_MS, ctx);
	}
}
