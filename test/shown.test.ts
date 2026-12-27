// What of a command people read in the line: without the start that says nothing about it, and never less than all that
// could matter.
import assert from "node:assert/strict";
import { it } from "node:test";
import { shownCommand } from "../src/shown.ts";

it("leaves out a leading cd, caffeinate -i and timeout, in any order", () => {
	for (const [command, shown] of [
		["npm test", "npm test"],
		["caffeinate -i npm test", "npm test"],
		["cd /Users/x/Work/clone-1/bots-roam && caffeinate -i npm test", "npm test"],
		["cd '/Users/x/My Work' && npm test", "npm test"],
		['cd "$HOME/My Work" && npm test', "npm test"],
		["cd /Users/x/My\\ Work && npm test", "npm test"],
		["cd a && cd b && timeout 600 npm test", "npm test"],
		["timeout 10m caffeinate -i npm test", "npm test"],
		["caffeinate -i timeout 1.5h npm test", "npm test"],
		["  cd /a &&\n  npm test", "npm test"],
	] as const)
		assert.equal(shownCommand(command), shown, command);
});

it("leaves everything else as it is", () => {
	for (const command of [
		"npm test && cd /a && npm run build",
		"cd /a; npm test",
		"cd /a || npm test",
		"cd /a & npm test",
		'cd "$(rm -rf x; pwd)" && npm test',
		'cd "`make dir`" && npm test',
		"cd $(make dir) && npm test",
		"cd /a > log && npm test",
		"caffeinate -is npm test",
		"caffeinate -i -t 5 npm test",
		"timeout -k 5 600 npm test",
		"timeouts 5 npm test",
		"PI=1 caffeinate -i npm test",
		"cd /a &&",
		"caffeinate -i",
		"caffeinate -i ",
		"timeout 600",
		"",
	])
		assert.equal(shownCommand(command), command, command);
});
