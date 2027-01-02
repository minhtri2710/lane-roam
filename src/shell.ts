import { type Default, defaultOf, isRunOf, nameOf, PROGRAMS } from "./suites.ts";

/** Thrown inside where a command is not understood: it then counts as no heavy one. */
class Unread extends Error {}

/** Stands in a word for what only the shell knows (a variable, a command's output). It matches nothing. */
const UNKNOWN = "\0";
const SPACE = /[ \t]/;
/** Not "\s": to bash a carriage return, a form feed or a no-break space is a part of the word. */
const ENDS_WORD = /[ \t\n;&|<>()]/;
/** Words after which a command starts, as after a ";". */
const BEFORE_COMMAND = new Set(["!", "{", "}", "if", "then", "elif", "else", "fi", "while", "until", "do", "done"]);
/** What starts a construct that holds words which are no commands. */
const NO_COMMAND = new Set(["for", "select", "function"]);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?\+?=/;

/**
 * The simple commands in bash's `text`, each as its words without quotes, also those in a subshell or in "$(…)".
 * Undefined where the text is not understood.
 */
export function commandsOf(text: string): string[][] | undefined {
	const found: string[][] = [];
	try {
		new Reader(text, found).list(false);
		return found;
	} catch {
		// `Unread`, or nested deeper than the stack goes.
		return undefined;
	}
}

class Reader {
	private at = 0;
	private readonly text: string;
	private readonly found: string[][];
	/** Of the here-documents whose text begins at the next line. */
	private readonly heredocs: { end: string; tabs: boolean; plain: boolean }[] = [];

	constructor(text: string, found: string[][]) {
		this.text = text;
		this.found = found;
	}

	/** Reads commands to the end, or within parentheses to the one that closes them; an array's words are no `commands`. */
	list(nested: boolean, commands = true): void {
		let words: string[] = [];
		const end = () => {
			if (words.length > 0 && commands) this.found.push(words);
			words = [];
		};
		while (this.at < this.text.length) {
			const char = this.text[this.at]!;
			if (SPACE.test(char)) this.at++;
			else if (this.text.startsWith("\\\n", this.at)) this.at += 2;
			else if (char === "\n") {
				end();
				this.at++;
				this.skipHeredocs();
			} else if (char === "#") this.at = this.to("\n");
			else if (char === ")") {
				if (!nested) throw new Unread();
				end();
				this.at++;
				return;
			} else if (char === "(") {
				if (words.length === 0 && this.text[this.at + 1] === "(") this.arithmetic(this.at);
				else {
					end();
					this.at++;
					this.list(true);
				}
			} else if (char === "<" || char === ">" || this.text.startsWith("&>", this.at)) this.redirection();
			else if (char === ";" || char === "&" || char === "|") {
				end();
				this.at++;
			} else {
				const from = this.at;
				const word = this.word();
				// Else this would go round forever.
				if (this.at === from) throw new Unread();
				// A file descriptor, as in "2>&1".
				if (/^\d+$/.test(word) && /[<>]/.test(this.text[this.at] ?? "")) continue;
				if (this.text[this.at] === "(" && ASSIGNMENT.test(word)) {
					this.at++;
					this.list(true, false);
					continue;
				}
				// A pattern, as in "!(a|b)".
				if (this.text[this.at] === "(" && words.length > 0 && /[?*+@!]$/.test(word)) throw new Unread();
				// Within it, "(" and "|" are no commands.
				if (words.length === 0 && word === "[[") {
					const close = /\s\]\](?=[\s;&|)]|$)/.exec(this.text.slice(this.at));
					if (close === null) throw new Unread();
					this.at += close.index + close[0].length;
					continue;
				}
				// Its patterns end with a ")" that closes nothing.
				if (words.length === 0 && this.text.slice(from, this.at) === "case") throw new Unread();
				if (words.every((each) => each === "time") && BEFORE_COMMAND.has(this.text.slice(from, this.at))) continue;
				words.push(word);
			}
		}
		if (nested) throw new Unread();
		end();
	}

	private to(what: string): number {
		const at = this.text.indexOf(what, this.at);
		return at === -1 ? this.text.length : at;
	}

	private word(): string {
		let word = "";
		while (this.at < this.text.length) {
			const char = this.text[this.at]!;
			if (ENDS_WORD.test(char)) break;
			if (char === "\\") {
				if (this.text[this.at + 1] !== "\n") word += this.text[this.at + 1] ?? "";
				this.at += 2;
			} else if (char === "'") word += this.single();
			else if (char === '"') word += this.double();
			else if (char === "$" && this.text[this.at + 1] === "'") {
				this.at++;
				while (++this.at < this.text.length && this.text[this.at] !== "'")
					if (this.text[this.at] === "\\") this.at++;
				if (this.at++ >= this.text.length) throw new Unread();
				word += UNKNOWN;
			} else if (char === "$" || char === "`") word += this.expansion();
			else {
				word += char;
				this.at++;
			}
		}
		return word;
	}

	private single(): string {
		const from = this.at + 1;
		const end = this.text.indexOf("'", from);
		if (end === -1) throw new Unread();
		this.at = end + 1;
		return this.text.slice(from, end);
	}

	private double(): string {
		let word = "";
		this.at++;
		while (this.at < this.text.length) {
			const char = this.text[this.at]!;
			if (char === '"') {
				this.at++;
				return word;
			}
			if (char === "\\") {
				word += this.text[this.at + 1] ?? "";
				this.at += 2;
			} else if (char === "$" || char === "`") word += this.expansion();
			else {
				word += char;
				this.at++;
			}
		}
		throw new Unread();
	}

	/** Reads over a "$…" or "`…`", and finds the commands it runs. */
	private expansion(): string {
		if (this.text[this.at] === "`") {
			let inner = "";
			while (++this.at < this.text.length && this.text[this.at] !== "`") {
				if (this.text[this.at] === "\\") this.at++;
				inner += this.text[this.at] ?? "";
			}
			if (this.at++ >= this.text.length) throw new Unread();
			new Reader(inner, this.found).list(false);
		} else if (this.text.startsWith("$((", this.at)) this.arithmetic(this.at + 1);
		else if (this.text.startsWith("$(", this.at)) {
			this.at += 2;
			this.list(true);
		} else if (this.text.startsWith("${", this.at)) {
			this.at += 2;
			while (this.text[this.at] !== "}") {
				const char = this.text[this.at];
				if (char === undefined) throw new Unread();
				if (char === "\\") this.at += 2;
				else if (char === "'") this.single();
				else if (char === '"') this.double();
				else if (char === "$" || char === "`") this.expansion();
				else this.at++;
			}
			this.at++;
		} else this.at += /^\$(?:\w+|[@*#?$!-])?/.exec(this.text.slice(this.at, this.at + 200))![0].length;
		return UNKNOWN;
	}

	/** Reads over a "((…))" at `from`. */
	private arithmetic(from: number): void {
		let open = 0;
		for (this.at = from; this.at < this.text.length; this.at++) {
			if (this.text[this.at] === "(") open++;
			else if (this.text[this.at] === ")" && --open === 0) {
				this.at++;
				return;
			}
		}
		throw new Unread();
	}

	/** Reads over a redirection and where it goes. */
	private redirection(): void {
		const [operator] = /^(?:&>>?|<<<|<<-?|<>|<&|>>|>&|>\||<|>)/.exec(this.text.slice(this.at, this.at + 3))!;
		this.at += operator.length;
		// "<(…)" and ">(…)" run commands.
		if ((operator === "<" || operator === ">") && this.text[this.at] === "(") {
			this.at++;
			this.list(true);
			return;
		}
		while (SPACE.test(this.text[this.at] ?? "")) this.at++;
		const from = this.at;
		const target = this.word();
		if (operator !== "<<" && operator !== "<<-") return;
		const plain = /['"\\]/.test(this.text.slice(from, this.at));
		this.heredocs.push({ end: target, tabs: operator === "<<-", plain });
	}

	private skipHeredocs(): void {
		for (const { end, tabs, plain } of this.heredocs.splice(0)) {
			let body = "";
			while (this.at < this.text.length) {
				const to = this.to("\n");
				const line = this.text.slice(this.at, to);
				this.at = to + 1;
				if ((tabs ? line.replace(/^\t+/, "") : line) === end) break;
				body += `${line}\n`;
			}
			if (!plain) new Reader(body, this.found).expansions();
		}
	}

	/** Reads text of which bash only runs the "$(…)" and "`…`". */
	private expansions(): void {
		while (this.at < this.text.length) {
			const char = this.text[this.at];
			if (char === "$" || char === "`") this.expansion();
			else this.at += char === "\\" ? 2 : 1;
		}
	}
}

const TIMEOUT_TAKES = ["-k", "--kill-after", "-s", "--signal"];
/** What runs the command after it, by name: which of its options take the next word, and how many words follow them. */
const RUNNERS: ReadonlyMap<string, { readonly takes?: readonly string[]; readonly words?: number }> = new Map([
	["env", { takes: ["-u", "--unset", "-C", "--chdir", "-S"] }],
	["timeout", { takes: TIMEOUT_TAKES, words: 1 }],
	["gtimeout", { takes: TIMEOUT_TAKES, words: 1 }],
	["caffeinate", { takes: ["-t", "-w"] }],
	["nice", { takes: ["-n", "--adjustment"] }],
	["time", {}],
	["nohup", {}],
	["exec", { takes: ["-a"] }],
	["command", {}],
]);

/** A command without what only sets it up: variables, `env`, `timeout 60`, `caffeinate -i` and the like. */
function bare(words: readonly string[]): readonly string[] {
	let left = words;
	for (;;) {
		while (left[0] !== undefined && ASSIGNMENT.test(left[0])) left = left.slice(1);
		const runner = RUNNERS.get(nameOf(left[0]));
		if (runner === undefined) return left;
		let at = 1;
		while (left[at]?.startsWith("-")) {
			// It only asks where the command is.
			if (nameOf(left[0]) === "command" && /^-[vV]+$/.test(left[at]!)) return [];
			at += runner.takes?.includes(left[at]!) ? 2 : 1;
		}
		left = left.slice(at + (runner.words ?? 0));
	}
}

/** Options of these name another folder to work in. */
const ELSEWHERE = new Set(["--dir", "--directory", "--chdir", "--cwd", "--prefix", "--manifest-path"]);

/** Whether a command may move itself or what comes after it to another folder. */
function moves(words: readonly string[]): boolean {
	const [name = ""] = bare(words);
	return (
		["cd", "pushd", "popd"].includes(name) ||
		// As in `bash -c "cd …"` and `eval "cd …"`.
		(words.some((word) => /^-\w*c\w*$/.test(word) || word === "eval") && words.some((word) => /\bcd\s/.test(word))) ||
		(words.some((word) => PROGRAMS.has(nameOf(word))) &&
			words.some((word) => word.startsWith("-C") || ELSEWHERE.has(word.split("=", 1)[0]!)))
	);
}

/**
 * The folder that the commands in `text` run in, as a leading `cd` names it, "." without one. Undefined where it is not
 * certain that all of them run there: a `cd` in a subshell, a pipe or the background moves only itself.
 */
export function folderOf(text: string): string | undefined {
	const all = commandsOf(text);
	if (all === undefined) return undefined;
	// Each character can be read in one way only: with two, ">&>>&>…" takes twice as long for every ">&>".
	const leads =
		/^\s*cd\s/.test(text) &&
		!/^(?:[^|&;\n]|(?<=[<>])&|(?<![<>])&(?=>))*\|(?!\|)/.test(text) &&
		!/(?<![&<>|])&(?![&>])/.test(text);
	if ((leads ? all.slice(1) : all).some(moves)) return undefined;
	if (!leads) return ".";
	const [, folder, more] = all[0]!;
	return folder === undefined || more !== undefined || folder.startsWith("-") || folder.includes(UNKNOWN)
		? undefined
		: folder;
}

/** What is heavy where a session is: the commands named there, and the defaults but for those turned off. */
export interface Heavy {
	readonly commands: readonly string[];
	/** Undefined: no defaults. */
	readonly off?: readonly Default[];
}

/** The heavy command that bash would run for `text`: an entry of `commands`, or the words of a default. */
export function heavyIn(text: string, { commands, off }: Heavy): string | undefined {
	const run = (commandsOf(text) ?? []).map(bare).filter(([first]) => first !== undefined && !NO_COMMAND.has(first));
	const named = commands.find((each) => run.some((words) => isRunOf(each.split(/\s+/), words)));
	if (named !== undefined || off === undefined) return named;
	return run.map(defaultOf).find((found) => found !== undefined && !off.includes(found.id))?.name;
}

/** Whether `command` can be listed as heavy: the words of one command, without what only sets it up. */
export const canBeHeavy = (command: string) => heavyIn(command, { commands: [command] }) !== undefined;
