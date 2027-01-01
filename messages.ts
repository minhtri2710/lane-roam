import { lanePlugin } from "./plugin.ts";

export const messages = lanePlugin.messages({
	en: {
		kindTitle: "Heavy lane",
		toolsNote: "Agents run test suites, builds and other heavy commands here, one at a time per machine.",
		toolsHidden: "Disabled here: agents here and below run heavy commands without waiting for each other.",
		toolRun: "Run a heavy command",
		heavy: "Heavy commands of this project",
		heavyNote:
			"One per line, by the words it starts with: npm test. Agents here can't run them with bash, only in the heavy " +
			"lane. Only people change this list.",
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
