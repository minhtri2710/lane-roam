// What a repository says of its own tests, in a file that goes with it: it adds heavy commands, and takes none away.
import { arr, type Context, checkValue, obj, opt, type Static, str, withCancel } from "@earendil-works/pi-roam/v1";
import type { ExecutionEnv } from "@earendil-works/pi-roam/v1/worker";
import { canBeHeavy } from "./shell.ts";

export const REPO_FILE = ".pi/lane.json";
/** How long a command waits for the file before it goes on without it. */
const READ_MS = 5000;

const Command = str({ min: 1, max: 200 });
const Said = obj({
	/** What to run while changing code. Only told to agents. */
	quick: opt(str({ min: 1, max: 500 })),
	/** The whole suite, once before a merge: heavy as well. */
	full: opt(Command),
	heavy: opt(arr(Command, { max: 50 })),
	/** Commands whose pass counts again while nothing changed: for each the repository vouches for what no file shows. */
	reuse: opt(arr(Command, { max: 20 })),
	/** Ignored folders that those commands write and don't read, from the folder of `.pi`. */
	writes: opt(arr(Command, { max: 20 })),
});

/** `problem`: why the file, or its `reuse`, is not used; that then says nothing. */
export interface Repo {
	readonly quick?: string;
	readonly commands: readonly string[];
	readonly reuse: readonly string[];
	/** From the root of the git repository. */
	readonly writes: readonly string[];
	readonly problem?: string;
}
export const SILENT: Repo = { commands: [], reuse: [], writes: [] };

/** Words of commands that are run for what they do, not for their answer. */
const DOES =
	/(^|[^a-z])((pre|post|re|un)?(build|deploy|release|publish|migrate|install|seed|reset|clean)|ci|gate|push|add|drop|start|serve|dev|fix|update|u)(?![a-z])|(^|[\s:-])migrations?(?![a-z/])/i;
const does = (command: string) => DOES.test(command.replace(/([a-z\d])([A-Z])/g, "$1 $2"));
/** A folder below the root that may hold only output. */
const isOutput = (path: string) =>
	path.split("/").every((part) => !["", ".", "..", ".git"].includes(part) && !part.startsWith(".env")) &&
	// Of installed packages only the caches that tools keep among them.
	!/(^|\/)node_modules(?!\/\.(vite|cache|tmp))/.test(path);

/** What the text of a repository's file says. */
export function repoOf(text: string): Repo {
	const wrong = (why: string): Repo => ({ ...SILENT, problem: `${REPO_FILE} is not used: ${why}` });
	let said: unknown;
	try {
		said = JSON.parse(text);
	} catch (error) {
		return wrong(`it is no JSON (${(error as Error).message})`);
	}
	const not = checkValue(Said, said);
	if (not !== undefined) return wrong(not);
	const { quick, full, heavy = [], reuse = [], writes = [] } = said as Static<typeof Said>;
	const commands = [...(full === undefined ? [] : [full]), ...heavy].map((each) => each.trim());
	const none = [...commands, ...reuse].find((each) => !canBeHeavy(each));
	if (none !== undefined) return wrong(`"${none}" would match nothing: name one command, without cd, variables or &&`);
	const used = { commands, ...(quick === undefined ? {} : { quick }) };
	/** The rest of the file still counts. */
	const noReuse = (why: string): Repo => ({ ...SILENT, ...used, problem: `${REPO_FILE}: nothing is reused: ${why}` });
	const acts = reuse.find(does);
	if (acts !== undefined) return noReuse(`"reuse" can't name "${acts}": it is run for what it does`);
	const kept = writes.find((each) => !isOutput(each));
	if (kept !== undefined) return noReuse(`"writes" can't name "${kept}": only a folder of output below the root`);
	return { ...used, reuse, writes };
}

/**
 * What the file says that is nearest above `folder`, no higher than its git repository; outside of one, the folder's own.
 * A file that can't be read, or a machine that doesn't answer in time, says nothing.
 */
export async function repoAt(env: ExecutionEnv, folder: string, context: Context): Promise<Repo> {
	const reading = withCancel(context);
	const late = setTimeout(() => reading.cancel(), READ_MS);
	try {
		const at = await env.absolutePath(folder, reading.context);
		if (!at.ok) return SILENT;
		const parts = at.value.split("/").filter((part) => part !== "");
		const above = parts.map((_, up) => `/${parts.slice(0, parts.length - up).join("/")}`);
		const found = await Promise.all(
			above.map(async (each) => {
				const [text, git] = await Promise.all([
					env.readTextFile(`${each}/${REPO_FILE}`, reading.context),
					env.exists(`${each}/.git`, reading.context),
				]);
				return { text: text.ok ? text.value : undefined, git: git.ok && git.value };
			}),
		);
		const root = found.findIndex(({ git }) => git);
		const nearest = found.slice(0, Math.max(root, 0) + 1).findIndex(({ text }) => text !== undefined);
		if (nearest === -1) return SILENT;
		const repo = repoOf(found[nearest]!.text!);
		const below = root === -1 ? "" : above[nearest]!.slice(above[root]!.length + 1);
		return below === "" ? repo : { ...repo, writes: repo.writes.map((each) => `${below}/${each}`) };
	} catch {
		context.abortSignal?.throwIfAborted();
		return SILENT;
	} finally {
		clearTimeout(late);
		reading.cancel();
	}
}
