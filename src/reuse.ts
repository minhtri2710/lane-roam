// A command that a repository lets count again: it doesn't run a second time while nothing it depends on changed.

import { createHash } from "node:crypto";
import { type Context, epochNow, reportError, type SessionId } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { chord, type ExecutionEnv } from "@earendil-works/pi-roam/v1/worker";
import { Passed } from "../contract.ts";
import { fingerprint, type Print, same } from "./fingerprint.ts";
import type { Repo } from "./repo.ts";
import { shownCommand } from "./shown.ts";

/** What a command would run on now, and its earlier pass on just that, in words. */
interface Look {
	readonly print: Print;
	readonly earlier?: string;
}

export interface Reuse {
	look(context: Context): Promise<Look>;
	/** Forgets the command's pass, on whatever it ran, before a run that may not pass. Whether it is gone. */
	drop(context: Context): Promise<boolean>;
	/** Keeps a pass that began on `before` and ended now; why it can't count, if so. */
	keep(before: Print, startedAt: number, context: Context): Promise<string | undefined>;
}

/** `command`'s reuse in `folder`; undefined unless it is just a command that `repo` lets count again, and nothing more. */
export function reuseOf(
	{ env, folder, command, repo }: { env: ExecutionEnv; folder: string; command: string; repo: Repo },
	{ session, machine }: { session: SessionId; machine: MachineId },
): Reuse | undefined {
	const shown = shownCommand(command).trim();
	const bare = shown.replace(/[ \t]+/g, " ");
	if (!repo.reuse.includes(bare)) return undefined;
	/** The command, by whatever path or link `folder` is named. */
	const taskOf = async (context: Context) => {
		const at = await env.canonicalPath(folder, context);
		if (!at.ok) throw new Error(at.error.message);
		return createHash("sha256")
			.update(JSON.stringify([machine, at.value, bare]))
			.digest("hex");
	};
	const take = (context: Context) => fingerprint(env, folder, JSON.stringify([machine, bare]), repo.writes, context);
	/** Without it the command just runs, and its pass counts for nothing. */
	const orElse = async <A>(act: Promise<A>, otherwise: A, context: Context) => {
		try {
			return await act;
		} catch (error) {
			context.abortSignal?.throwIfAborted();
			reportError("lane: an earlier pass", error, context);
			return otherwise;
		}
	};
	const failed = "it can't be told what it depends on";
	const look = async (context: Context): Promise<Look> => {
		const print = await take(context);
		if (!("key" in print)) return { print };
		const task = await taskOf(context);
		const [pass] = await chord(
			async (ctx) => (await ctx.get(Passed, { session })).find({ task, key: print.key }, ctx),
			context,
		);
		return pass === undefined ? { print } : { print, earlier: earlierOf(bare, pass) };
	};
	const keep = async (before: Print, startedAt: number, context: Context) => {
		const after = await take(context);
		if (!("key" in after)) return after.why;
		if (!same(before, after)) return "files changed while it ran";
		const task = await taskOf(context);
		const at = epochNow();
		const pass = { at, seconds: Math.round((at - startedAt) / 1000) };
		await chord(
			async (ctx) => (await ctx.get(Passed, { session })).keep({ task, key: after.key, pass }, ctx),
			context,
		);
		return undefined;
	};
	const drop = async (context: Context) => {
		const task = await taskOf(context);
		await chord(async (ctx) => (await ctx.get(Passed, { session })).drop({ task }, ctx), context);
		return true;
	};
	return {
		drop: (context) => orElse(drop(context), false, context),
		look: (context) => orElse(look(context), { print: { why: failed } }, context),
		keep: (before, startedAt, context) =>
			orElse<string | undefined>(keep(before, startedAt, context), failed, context),
	};
}

const earlierOf = (command: string, { at, seconds }: { readonly at: number; readonly seconds: number }): string => {
	const minutes = Math.round((Date.now() - at) / 60_000);
	return (
		`Not run now. This is an EARLIER result: "${command}" passed here at ${new Date(at).toISOString()} (${minutes} min ago, ` +
		`in ${seconds} s), and no file, variable or program it depends on has changed since. Its output was not kept. ` +
		"To run it anyway, pass fresh: true."
	);
};
