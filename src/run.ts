import {
	arr,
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
import { Named, RUN_TOOL, Seat, SeatOver } from "../contract.ts";
import { limitsOf } from "./limits.ts";
import { repoAt, SILENT } from "./repo.ts";
import { reuseOf } from "./reuse.ts";
import { folderOf } from "./shell.ts";
import { keptCommand } from "./shown.ts";
import { watched } from "./watched.ts";

const TIMEOUT_S = 3600;
/** Longer than a watcher (`watched`) takes to notice that the last holder's worker was killed. */
const SETTLE_MS = 2000;

/** How long an ended command waits for the server to take note of it. */
const OVER_MS = 5000;

/** What the agent's bash answers scripts with. */
/** What bash answers, and what the lane has to say about the repository's file or an earlier pass. */
const Ran = obj(
	{ output: str(), truncated: bool(), fullOutputPath: opt(str()), exitCode: int(), notes: opt(arr(str())) },
	{ open: true },
);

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
			"hold the lane. Don't send the command to the background either: the lane is free once the shell ends.",
		parameters: obj({
			command: described(str({ min: 1 }), "The bash command."),
			timeout: opt(
				described(
					int({ min: 1 }),
					`Seconds the command may run, not counting the wait for its turn (${TIMEOUT_S} when left out).`,
				),
			),
			fresh: opt(
				described(
					bool(),
					"true: runs it also where the repository lets an earlier pass count (the answer then says so).",
				),
			),
		}),
		structuredOutputSchema: Ran,
		execute: async ({ command, timeout = TIMEOUT_S, fresh = false }, api, context) => {
			const location = await harness()?.location(conversationKey(api.conversationId), context);
			if (location === undefined) throw invalid("args", "You have no machine to run commands on.");
			const folder = folderOf(command);
			const env = await harness()?.env(location, context);
			const repo = env === undefined || folder === undefined ? SILENT : await repoAt(env, folder, context);
			const notes: string[] = repo.problem === undefined ? [] : [repo.problem];
			const reuse =
				env === undefined || folder === undefined
					? undefined
					: reuseOf({ env, folder, command, repo }, { session: session(), machine: location.machine });
			const already = fresh ? undefined : (await reuse?.look(context))?.earlier;
			if (already !== undefined) return earlierAnswer(already);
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
					// Again, as the wait may have been long, and another agent may have just run it.
					const now = await reuse?.look(run.context);
					if (!fresh && now?.earlier !== undefined) {
						await sayOver(ctx, mine);
						return earlierAnswer(now.earlier);
					}
					if (now !== undefined && !(await reuse!.drop(now.print, run.context)))
						notes.push(
							"An earlier pass of this command could not be forgotten: if this run fails, use fresh: true next time.",
						);
					const limits = env === undefined ? "" : await limitsOf(env, command, folder, run.context);
					const startedAt = Date.now();
					const whole = watched(limits + command);
					// Rejected by the stop, it ends this call, which ends the bash call it left.
					const ran = await api.executeTool("bash", { command: whole, timeout }, run.context);
					const result = ran.structuredOutput as Static<typeof Ran> | undefined;
					// After a stop, a timeout or a lost link there is no exit code: the command may still run there.
					if (typeof result?.exitCode === "number") await sayOver(ctx, mine);
					if (now !== undefined && result?.exitCode === 0) {
						const not = await reuse!.keep(now.print, startedAt, run.context);
						if (not !== undefined) notes.push(`This pass won't count again: ${not}`);
					}
					const answer = {
						output: [{ type: "text" as const, text: result?.output ?? "" }],
						diagnostics: [
							...ran.diagnostics,
							...notes.map((message) => ({ severity: "info" as const, code: "lane", message })),
						],
					};
					return ran.isError || result === undefined
						? { ...answer, isError: true, ...(result === undefined ? {} : { structuredOutput: result }) }
						: { ...answer, structuredOutput: notes.length === 0 ? result : { ...result, notes } };
				} catch (error) {
					throw ended === "stopped" ? stoppedByPerson() : ended === "lost" ? lostTurn() : error;
				} finally {
					watch.cancel();
				}
			}, context);
		},
	});
}

const earlierAnswer = (text: string) => ({
	output: [{ type: "text" as const, text }],
	structuredOutput: { output: text, truncated: false, exitCode: 0 },
});

/** Says that the command is over. Unsaid, the next one on another machine only waits longer. */
const sayOver = (ctx: Call, mine: ParamsOf<typeof SeatOver>) =>
	Promise.race([ctx.get(SeatOver, mine).then((seat) => seat.over({}, ctx)), sleep(OVER_MS, ctx)]).catch(() => {});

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
			turn = seat.turn.value;
			// Meanwhile the server's part may have been loaded anew, and lets no one start for a while.
			if (turn.ahead > 0 || turn.stopped) continue;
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
