// How many workers a command in the lane gets, through the variables its tools read. A variable of Vitest, Cargo or Go
// beats what the repository's own settings say, so each is given only where nothing there sets it.
import type { Context } from "@earendil-works/pi-roam/v1";
import type { ExecutionEnv } from "@earendil-works/pi-roam/v1/worker";

type ShellExecOptions = NonNullable<Parameters<ExecutionEnv["exec"]>[1]>;

const PROBE_S = 10;
const GB = 1024 * 1024;

/**
 * Half the machine, since agents, their editors and servers, or production, run beside the lane: a worker for every
 * second core, and no more than half the memory holds at 2 GB each. `kb`: the machine's memory.
 */
export const workersOf = (cores: number, kb: number) =>
	Math.max(1, Math.min(Math.floor(cores / 2), Math.floor(Math.round(kb / GB) / 4)));

/** What sets Vitest's workers, in its settings, a script or a command. */
const VITEST_SET =
	"(max|min)-?workers|file-?parallelism|pool-?options|(max|min)-?(threads|forks)|single-?(thread|fork)|VITEST_(MAX|MIN)_";

const MACHINE = `cores=$(nproc 2>/dev/null || getconf _NPROCESSORS_ONLN) || exit 1
if [ -r /proc/meminfo ]; then kb=$(awk '$1 == "MemTotal:" { print $2 }' /proc/meminfo)
else kb=$(($(sysctl -n hw.memsize) / 1024)); fi
echo "machine $cores $kb"
`;

/**
 * Says for each tool of the repository whether nothing there, nor in the person's own settings, sets its workers.
 * `unset_in_repo`: no file that git tracks or would add names it, nor an ignored one of variables or of Vite's settings.
 */
const TOOLS = `top=$(git rev-parse --show-toplevel 2>/dev/null) || exit 0
unset_in_repo() {
	git -C "$top" grep -qiIE --untracked "$1" -- . ':!*.md' ':!*-lock.*' ':!*.lock' 2>/dev/null
	[ $? -eq 1 ] || return 1
	! git -C "$top" ls-files -z -o -i --exclude-standard -- ':(glob)**/.env*' ':(glob)**/.env*/**' ':(glob)**/vite*' ':(exclude,glob)**/node_modules/**' | (cd "$top" && xargs -0 grep -siE "$1" /dev/null) | grep -q .
}
if { [ -f package.json ] || [ -f "$top/package.json" ]; } && unset_in_repo '${VITEST_SET}'; then echo vitest; fi
if { [ -f Cargo.toml ] || [ -f "$top/Cargo.toml" ]; } && unset_in_repo 'RUST_TEST_THREADS|CARGO_BUILD_JOBS'; then
	at=$PWD
	set -- /dev/null "\${CARGO_HOME:-$HOME/.cargo}"/config*
	while [ "$at" != / ]; do
		set -- "$@" "$at"/.cargo/config*
		at=$(dirname "$at")
	done
	for file; do
		shift
		[ -f "$file" ] && set -- "$@" "$file"
	done
	jobs='jobs|RUST_TEST_THREADS|include'
	git -C "$top" grep -qE --untracked "$jobs" -- ':(glob)**/.cargo/config*' 2>/dev/null
	if [ $? -eq 1 ]; then
		cat /dev/null "$@" | grep -qE "$jobs"
		[ $? -eq 1 ] && echo cargo
	fi
fi
if { [ -f go.mod ] || [ -f go.work ]; } && unset_in_repo GOFLAGS; then
	flags=$(GOTOOLCHAIN=local go env GOFLAGS 2>/dev/null) && [ -z "$flags" ] && echo go
fi
exit 0
`;

/** Each tool's variables, for the number that the shell has in LANE_WORKERS. */
const VARIABLES: Readonly<Record<string, readonly (readonly [name: string, value: string])[]>> = {
	vitest: [["VITEST_MAX_WORKERS", "$LANE_WORKERS"]],
	cargo: [
		["CARGO_BUILD_JOBS", "$LANE_WORKERS"],
		["RUST_TEST_THREADS", "$LANE_WORKERS"],
	],
	go: [["GOFLAGS", "-p=$LANE_WORKERS"]],
};

/**
 * The shell's line that limits `command` on the machine of `env`, empty where the machine doesn't say what it has. `folder`:
 * where the command runs; unknown, only LANE_WORKERS is given, which no tool reads by itself.
 */
export async function limitsOf(
	env: ExecutionEnv,
	command: string,
	folder: string | undefined,
	context: Context,
): Promise<string> {
	let said = "";
	const at = folder === undefined ? undefined : await env.absolutePath(folder, context);
	const where = at?.ok ? { cwd: at.value } : undefined;
	const onOutput: ShellExecOptions["onOutput"] = (text, _, { stream }) => {
		if (stream === "stdout") said += text;
	};
	const script = where === undefined ? MACHINE : MACHINE + TOOLS;
	await env.exec(script, { timeout: PROBE_S, onOutput, ...where }, context);
	context.abortSignal?.throwIfAborted();
	const machine = /^machine (\d+) (\d+)$/m.exec(said);
	if (machine === null) return "";
	const tools = said.split("\n").filter((tool) => tool !== "vitest" || !new RegExp(VITEST_SET, "i").test(command));
	const given = [["LANE_WORKERS", String(workersOf(Number(machine[1]), Number(machine[2])))] as const];
	const lines: string[] = [];
	for (const [name, value] of [...given, ...tools.flatMap((tool) => VARIABLES[tool] ?? [])])
		lines.push(`export ${name}="\${${name}:-${value}}"`);
	return `${lines.join("; ")}\n`;
}
