/** A folder as `cd` takes it: plain or quoted, running nothing. */
const FOLDER = /(?:'[^']*'|"(?:[^"\\$`]|\\.|\$(?!\())*"|[^\s\\;&|<>()$`"'#]|\\.|\$(?!\())+/;
/** What may stand before a command without saying anything about it. A command must follow. */
const START = new RegExp(
	`^\\s*(?:cd\\s+${FOLDER.source}\\s*&&|caffeinate\\s+-i\\s|timeout\\s+\\d+(?:\\.\\d+)?[smhd]?\\s)\\s*(?=[^\\s;&|<>()#-])`,
	"s",
);

/** `command` as people read it in the line: without a leading `cd … &&`, `caffeinate -i` and `timeout N`. */
export function shownCommand(command: string): string {
	let shown = command;
	while (START.test(shown)) shown = shown.replace(START, "");
	return shown;
}
