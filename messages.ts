import { lanePlugin } from "./plugin.ts";
import type { Default } from "./src/suites.ts";

const DEFAULT_TITLES: Readonly<Record<Default, string>> = {
	vitest: "Vitest",
	playwright: "Playwright",
	jest: "Jest",
	"package-test": "npm, pnpm and yarn test",
	"cargo-test": "cargo test",
	"cargo-build": "cargo build",
	"cargo-clippy": "cargo clippy",
	"go-test": "go test ./...",
};

export const messages = lanePlugin.messages({
	en: {
		kindTitle: "Heavy lane",
		toolsNote: "Agents run test suites, builds and other heavy commands here, one at a time per machine.",
		toolsHidden: "Disabled here: agents here and below run heavy commands without waiting for each other.",
		toolRun: "Run a heavy command",
		heavy: "Heavy commands of this project",
		heavyNote:
			"One per line, by the words it starts with: npm test. Agents here can't run them with bash, only in the heavy " +
			"lane. A command that also names a file or a filter still runs with bash. Only people change this list.",
		defaults: "Kept for the lane in every project",
		defaultsNote: "Only runs of a whole suite or build. Off: agents here may run them with bash.",
		defaultOf: (id: Default) => DEFAULT_TITLES[id],
		heavySave: "Save",
		lane: "Heavy lane",
		laneOn: (machine: string) => `Heavy lane on ${machine}`,
		otherSession: "A session you can't see",
		running: "Running",
		runningFor: (minutes: number) => (minutes < 1 ? "Running, under 1 min" : `Running, ${minutes} min`),
		starting: "Starting",
		inLine: (place: number) => `#${place} in line`,
		waiting: (count: number) => `${count} waiting`,
		cut: (characters: number) => `Cut here: only the first ${characters} characters are kept.`,
		stopping: "Stopping",
		stopShort: "Stop",
		stop: (command: string) => `Stop ${command}`,
		cardRan: (command: string) => `Ran in the heavy lane: ${command}`,
		cardRunning: (command: string) => `In the heavy lane: ${command}`,
		cardRanSome: "Ran a command in the heavy lane",
		cardRunningSome: "A command in the heavy lane",
	},
});
