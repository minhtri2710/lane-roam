// Which commands run a whole suite or build of a common tool, and which only a part of it. Where a word is not known to
// leave the run whole, the command counts as a part: it is better to let a heavy one pass than to hold back a quick one.

/** The defaults, by what a person can turn off in a project. */
export const DEFAULTS = [
	"vitest",
	"playwright",
	"jest",
	"package-test",
	"cargo-test",
	"cargo-build",
	"cargo-clippy",
	"go-test",
] as const;
export type Default = (typeof DEFAULTS)[number];

/** The words after a command that leave it a whole run; every other one may narrow it. */
// A settings file is not among them for Vitest, Jest and Playwright: another one often holds another, smaller suite.
interface Whole {
	/** Options without a value, or with one after "=". */
	readonly flags: ReadonlySet<string>;
	/** Options that take the next word, unless a "=" gives the value. */
	readonly takes: ReadonlySet<string>;
	readonly words: ReadonlySet<string>;
}
const whole = (flags: string, takes: string, words = ""): Whole => ({
	flags: new Set(flags.split(" ")),
	takes: new Set(takes.split(" ")),
	words: new Set(words.split(" ")),
});

const VITEST = whole(
	"run coverage no-coverage silent pass-with-no-tests color no-color globals isolate no-isolate file-parallelism " +
		"no-file-parallelism no-watch watch=false no-cache allow-only log-heap-usage hide-skipped-tests update -u",
	"reporter output-file pool max-workers min-workers test-timeout hook-timeout teardown-timeout retry bail " +
		"environment mode",
	"run",
);
const JEST = whole(
	"coverage no-coverage ci run-in-band -i silent verbose no-cache pass-with-no-tests force-exit detect-open-handles colors bail -b " +
		"no-watchman log-heap-usage update-snapshot -u json watch=false watch-all=false",
	"max-workers -w reporters test-timeout output-file coverage-directory coverage-reporters env",
);
const PLAYWRIGHT = whole(
	"headed quiet forbid-only fully-parallel pass-with-no-tests -x update-snapshots -u",
	"workers -j retries reporter timeout global-timeout output trace max-failures repeat-each",
);
const CARGO = whole(
	"workspace all all-targets all-features no-default-features release -r no-fail-fast no-run keep-going quiet -q " +
		"verbose -v vv locked offline frozen tests bins examples benches fix allow-dirty allow-staged no-deps nocapture " +
		"show-output include-ignored",
	"features -F target target-dir profile jobs -j message-format color config -Z test-threads format -D -W -A",
);
const GO = whole(
	"-v race cover json failfast trimpath benchmem -a -x",
	"count timeout -p parallel tags mod vet shuffle coverprofile covermode coverpkg ldflags gcflags",
	"./... ... all",
);
const both = (key: "flags" | "takes") => [VITEST, JEST, PLAYWRIGHT].flatMap((tool) => [...tool[key]]);
/**
 * A package's script, whose runner is not known, and npm's own options after it. "-w" watches in one and takes a number in
 * another.
 */
const SCRIPT: Whole = {
	flags: new Set([...both("flags"), "if-present", "workspaces", "ws", "-s"]),
	takes: new Set([...both("takes").filter((option) => option !== "-w"), "prefix"]),
	words: new Set(["run"]),
};

/** "--maxWorkers" and "--max-workers" are one option, as are Go's "-race" and "--race"; "-c" stays "-c". */
const optionOf = (word: string) =>
	/^-\w$/.test(word) ? word : word.replace(/^--?/, "").replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);

/** Whether one of `words` may leave a part of the run out. */
function narrows(words: readonly string[], { flags, takes, words: known }: Whole): boolean {
	for (let at = 0; at < words.length; at++) {
		const word = words[at]!;
		if (word === "--") continue;
		if (!word.startsWith("-")) {
			if (!known.has(word)) return true;
			continue;
		}
		const [said, value] = word.split("=", 2) as [string, string?];
		// "--coverage.enabled" sets a part of "--coverage".
		const option = optionOf(said).split(".")[0]!;
		// "-j4", "-Dwarnings"
		if (takes.has(option) || (/^-(?:\w\d+$|[DWAF]\w)/.test(word) && takes.has(word.slice(0, 2)))) {
			if (takes.has(option) && value === undefined) at++;
		} else if (value === undefined ? !flags.has(option) : !flags.has(option) && !flags.has(`${option}=${value}`))
			return true;
	}
	return false;
}

export const nameOf = (word: string | undefined) => word?.slice(word.lastIndexOf("/") + 1) ?? "";

const TOOLS: ReadonlyMap<string, Whole> = new Map([
	["vitest", VITEST],
	["playwright", PLAYWRIGHT],
	["jest", JEST],
]);
const MANAGERS = new Set(["npm", "pnpm", "yarn"]);
/** Programs that can work in another folder than the one they are started in. */
export const PROGRAMS: ReadonlySet<string> = new Set([...MANAGERS, "cargo", "go", "npx", "make", "env"]);
/** What may stand between a program and its subcommand without choosing a package. */
const MANAGER = whole(
	"silent -s quiet -q recursive -r workspaces ws if-present color no-color",
	"prefix dir -C cwd loglevel reporter",
);
const PNPM: Whole = {
	...MANAGER,
	flags: new Set([...MANAGER.flags, ..."workspace-root -w parallel stream bail no-bail sort no-sort".split(" ")]),
	takes: new Set([...MANAGER.takes, "workspace-concurrency"]),
};
const NPX = whole("yes -y no-install no", "");
const ALIASES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
	npm: { t: "test", tst: "test" },
	pnpm: { t: "test" },
	cargo: { t: "test", b: "build" },
};

/** `words` without the options before the first other word; undefined where one of them may choose a package. */
function past(words: readonly string[], options: Whole): readonly string[] | undefined {
	let at = 0;
	while (words[at]?.startsWith("-")) {
		const [said, value] = words[at]!.split("=", 2) as [string, string?];
		if (words[at] === "--" || options.flags.has(optionOf(said))) at++;
		else if (options.takes.has(optionOf(said))) at += value === undefined ? 2 : 1;
		else return undefined;
	}
	return words.slice(at);
}

/**
 * A command in the one form its spellings share: "npx vitest run" as "vitest run", "npm run -s test" as "npm test",
 * "cargo +nightly t" as "cargo test". As it is where it is another command, or may choose a package.
 */
function plain(words: readonly string[]): readonly string[] {
	const [first, ...rest] = words;
	const name = nameOf(first);
	const tool = (left: readonly string[] | undefined) => {
		const called = nameOf(left?.[0]).replace(/(?<=.)@.*$/, "");
		return TOOLS.has(called) ? [called, ...left!.slice(1)] : undefined;
	};
	if (name === "npx" || name === "bunx") return tool(past(rest, NPX)) ?? words;
	if (MANAGERS.has(name)) {
		const options = name === "pnpm" ? PNPM : MANAGER;
		let left = past(rest, options);
		if (left?.[0] === "exec" || left?.[0] === "dlx" || left?.[0] === "x")
			return tool(past(left.slice(1), NPX)) ?? words;
		const script = left?.[0] === "run" || left?.[0] === "run-script";
		if (script) left = past(left!.slice(1), options);
		// Without a script of that name Yarn runs the tool, also after "run", and pnpm only without.
		if ((name === "yarn" || (name === "pnpm" && !script)) && tool(left) !== undefined) return tool(left)!;
		if (left?.[0] === undefined) return words;
		return [name, ALIASES[name]?.[left[0]] ?? left[0], ...left.slice(1)];
	}
	if (name === "cargo") {
		const left = past(rest[0]?.startsWith("+") ? rest.slice(1) : rest, CARGO);
		return left?.[0] === undefined ? words : [name, ALIASES.cargo![left[0]] ?? left[0], ...left.slice(1)];
	}
	return name === "go" ? [name, ...rest] : (tool(words) ?? words);
}

/** What leaves a run of `command`, in its plain form, whole; undefined for a command whose words mean nothing here. */
function argsOf([name = ""]: readonly string[]): Whole | undefined {
	if (MANAGERS.has(name)) return SCRIPT;
	return name === "cargo" ? CARGO : name === "go" ? GO : TOOLS.get(name);
}

const SUBCOMMANDS: Readonly<Record<string, Default>> = {
	"playwright test": "playwright",
	"npm test": "package-test",
	"pnpm test": "package-test",
	"yarn test": "package-test",
	"cargo test": "cargo-test",
	"cargo build": "cargo-build",
	"cargo clippy": "cargo-clippy",
	"go test": "go-test",
};

/** The default that the command `words` is a whole run of, and the words to name it by. */
export function defaultOf(words: readonly string[]): { readonly id: Default; readonly name: string } | undefined {
	const command = plain(words);
	const [tool = ""] = command;
	const long = command.slice(0, 2).join(" ");
	const short = tool === "vitest" || tool === "jest";
	const id = short ? tool : SUBCOMMANDS[long];
	const name = short ? tool : long;
	if (id === undefined) return undefined;
	const rest = command.slice(name.split(" ").length);
	// Without a pattern Go tests the one package where it is.
	if (id === "go-test" && !rest.some((word) => GO.words.has(word))) return undefined;
	return narrows(rest, argsOf(command)!) ? undefined : { id, name };
}

/** Whether the command `words` starts with those of `entry`, and, of a tool known here, runs no less than it. */
export function isRunOf(entry: readonly string[], words: readonly string[]): boolean {
	const named = plain(entry);
	const [first, ...rest] = plain(words);
	const starts =
		(first === named[0] || nameOf(first) === named[0]) && named.slice(1).every((word, at) => word === rest[at]);
	if (!starts) return false;
	const args = argsOf(named);
	return args === undefined || !narrows(rest.slice(named.length - 1), args);
}
