import { COMMAND_SHOWN } from "../contract.ts";

/** A folder as `cd` takes it: on one line, plain or quoted, running nothing. */
const FOLDER = /(?:'[^'\n]*'|"(?:[^"\\$`\n]|\\.|\$(?=\w))*"|[^\s\\;&|<>()$`"'#]|\\.|\$(?=\w))+/;
/**
 * What may stand before a command without saying anything about it. A command must follow. A line break would end the
 * `cd`, `caffeinate` or `timeout` and start another command, so only spaces and tabs count as space within them.
 */
const START = new RegExp(
	`^\\s*(?:cd[ \\t]+${FOLDER.source}[ \\t]*&&\\s*|caffeinate[ \\t]+-i[ \\t]+|timeout[ \\t]+\\d+(?:\\.\\d+)?[smhd]?[ \\t]+)(?=[^\\s;&|<>()#-])`,
);

/** `command` as people read it in the line: without a leading `cd … &&`, `caffeinate -i` and `timeout N`. */
export function shownCommand(command: string): string {
	let shown = command;
	while (START.test(shown)) shown = shown.replace(START, "");
	return shown;
}

/** What a seat keeps of `command` for people: all of it, or its start and "…". */
export const keptCommand = (command: string) =>
	command.length < COMMAND_SHOWN ? command : `${command.slice(0, COMMAND_SHOWN - 1)}…`;

/** Whether a kept command is only the start of one, also one that a worker of an older version cut without a mark. */
export const isCut = (kept: string) => kept.length >= COMMAND_SHOWN;
