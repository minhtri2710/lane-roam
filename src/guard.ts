// Keeps an agent's bash from running a heavy command of its project outside the lane.
import { type Context, reportError, type SessionId, sleep, withCancel } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { chord, type HookApi, hook, LiveDoc, type TaskId, ToolTask } from "@earendil-works/pi-roam/v1/worker";
import type { OpenHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { HeavyHere, RUN_TOOL } from "../contract.ts";
import { type Repo, repoAt } from "./repo.ts";
import { folderOf, type Heavy, heavyIn } from "./shell.ts";

/** How long a bash call waits for the server to say what is heavy, before it runs. */
const ASK_MS = 5000;

/** Refuses bash calls that would run a heavy command, but not the lane's own. */
export const guard = (session: () => SessionId, harness: () => OpenHarness | undefined) =>
	hook(ToolTask, {
		beforeTool: async (call, api, context) => {
			if (call.name !== "bash") return undefined;
			const { command } = call.arguments;
			if (typeof command !== "string") return undefined;
			const [here, repo] = await Promise.all([
				heavyHere(session(), context),
				repoOfCall(command, harness(), api, context),
			]);
			const all = { ...here, commands: [...here.commands, ...repo.commands] };
			const heavy = heavyIn(command, all);
			if (heavy === undefined || (call.parent && (await isLane(call.parent.taskId, api, context)))) return undefined;
			const has = (await api.agent(context)).callable.some(({ name }) => name === RUN_TOOL);
			const quick =
				repo.quick === undefined || heavyIn(repo.quick, all) !== undefined
					? ""
					: ` While you change code, this repository's quick check is enough, with bash: ${repo.quick}`;
			const problem = repo.problem === undefined ? "" : ` ${repo.problem}`;
			return { block: (has ? inLane(heavy) : noLane(heavy)) + quick + problem };
		},
	});

/**
 * Whether `task` is a call of the lane's tool. The harness says which call made another and what tool each is, so no agent
 * can claim it; it is stored, so a call that waited over an update of the plugin is still known.
 */
async function isLane(task: TaskId, api: HookApi, context: Context): Promise<boolean> {
	const live = await api.snapshot(LiveDoc, api.conversationId, context);
	const calls = [...(live?.tools ?? []), ...(live?.nestedTools ?? [])];
	return calls.some(({ taskId, name }) => taskId === task && name === RUN_TOOL);
}

/** What the repository says that `command` works in. */
async function repoOfCall(
	command: string,
	harness: OpenHarness | undefined,
	api: HookApi,
	context: Context,
): Promise<Repo> {
	const folder = folderOf(command);
	if (folder === undefined) return { commands: [] };
	try {
		const location = await harness?.location(conversationKey(api.conversationId), context);
		const env = location && (await harness?.env(location, context));
		return env === undefined ? { commands: [] } : await repoAt(env, folder, context);
	} catch (error) {
		context.abortSignal?.throwIfAborted();
		reportError("lane: reading the repository's file", error, context);
		return { commands: [] };
	}
}

const NOTHING: Heavy = { commands: [] };

/** This is about order, not safety: where the server doesn't answer, nothing is heavy. */
async function heavyHere(session: SessionId, context: Context): Promise<Heavy> {
	const asking = withCancel(context);
	try {
		return await Promise.race([
			chord(async (ctx) => (await ctx.get(HeavyHere, { session })).now({}, ctx), asking.context),
			sleep(ASK_MS, asking.context).then(() => NOTHING),
		]);
	} catch (error) {
		context.abortSignal?.throwIfAborted();
		reportError("lane: asking which commands are heavy", error, context);
		return NOTHING;
	} finally {
		asking.cancel();
	}
}

const inLane = (heavy: string) =>
	`"${heavy}" is a heavy command here, so it didn't run. Run the whole command with ${RUN_TOOL}, which takes ` +
	"turns with the other agents on this machine.";

const noLane = (heavy: string) =>
	`"${heavy}" is a heavy command here: it runs only with ${RUN_TOOL}, which you don't have, so it didn't run. ` +
	"Say so to whoever gave you this work.";
