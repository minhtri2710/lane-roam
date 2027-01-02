// Reads each bash text of the JSON list on stdin, in a process of its own: one that never ends stops only this one. Says
// how far it came, so that the text it hung on is known.
import { readFileSync, writeSync } from "node:fs";
import { commandsOf, folderOf } from "../src/shell.ts";

const texts = JSON.parse(readFileSync(0, "utf8")) as string[];
for (const text of texts) {
	const read = { commands: commandsOf(text), folder: folderOf(text) };
	writeSync(1, `${JSON.stringify(read)}\n`);
}
