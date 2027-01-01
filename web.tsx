import { defineFacet, type MessageData, Translations } from "@earendil-works/pi-roam/v1";
import { BuildIcon, CheckRow } from "@earendil-works/pi-roam/v1/web";
import { CodingRailSections } from "@earendil-works/pi-roam/v1/web/coding";
import { switchesPage } from "@earendil-works/pi-roam/v1/web/harness";
import { type CardCall, type Label, toolCard } from "@earendil-works/pi-roam/v1/web/transcript";
import { LANE_SWITCHES, LaneTools, RUN_TOOL } from "./contract.ts";
import { HeavySetting } from "./heavy.tsx";
import { LaneSection } from "./lane.tsx";
import { messages } from "./messages.ts";
import { lanePlugin } from "./plugin.ts";

/** A call's label: its command where its arguments are whole. */
function label(call: CardCall, verb: "cardRan" | "cardRunning"): Label {
	const command = call.args.kind === "object" ? call.args.value.command : undefined;
	return typeof command === "string"
		? { kind: "command", verb: messages.message(verb, command), object: command }
		: { kind: "command", verb: messages.message(`${verb}Some`) };
}

/** Where a running call stands: its place in the line, from its live details. */
function place(details: unknown): MessageData | undefined {
	const { ahead, running } = (details ?? {}) as { ahead?: unknown; running?: unknown };
	if (running === true) return messages.message("running");
	return typeof ahead !== "number"
		? undefined
		: ahead === 0
			? messages.message("starting")
			: messages.message("inLine", ahead);
}

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	self.contribute(CodingRailSections, [
		{ slot: "body", part: lanePlugin.id("line"), order: 5, component: LaneSection },
	]);
	toolCard(self, RUN_TOOL, {
		describe: (call) => label(call, "cardRan"),
		running: (call) => label(call, "cardRunning"),
		description: ({ status, details }) => (status === "running" ? place(details) : undefined),
	});
	switchesPage(self, LaneTools, {
		makeRow: CheckRow,
		title: messages.message("kindTitle"),
		icon: BuildIcon,
		switches: LANE_SWITCHES,
		note: messages.message("toolsNote"),
		hiddenLine: messages.message("toolsHidden"),
		labels: { run: { label: messages.message("toolRun") } },
		more: HeavySetting,
	});
});
