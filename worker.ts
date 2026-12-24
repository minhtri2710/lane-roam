import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { defineExtension, section, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import {
	HarnessPlugins,
	SessionHarness,
	switchedTools,
	switchesTools,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { LANE_SWITCHES, LaneTools, RUN_TOOL } from "./contract.ts";
import { lanePlugin } from "./plugin.ts";
import { runTool } from "./src/run.ts";

const RULE =
	`Run heavy commands (whole test suites, browser tests, full builds) with \`${RUN_TOOL}\`, not with bash: agents on ` +
	"this machine take turns there, so they don't slow each other down or make each other's tests fail. Quick checks (one " +
	"test file, a type check) and servers stay in bash.";

export default defineFacet((host) => {
	contribute(host, lanePlugin.id("agents"), (self) => {
		const harness = self.registry(SessionHarness);
		const runtime = self.registry(WorkerRuntime);
		switchedTools(self, LaneTools, [
			runTool(
				() => runtime.value.session,
				() => harness.value,
			),
		]);
		switchesTools(self, LaneTools, {
			description:
				"Heavy lane: run test suites, builds and other heavy commands one at a time per machine, across all agents.",
			names: LANE_SWITCHES,
			seed: "Heavy lane",
		});
		self.contribute(HarnessPlugins, [
			defineExtension({
				name: lanePlugin.id("rule"),
				sections: [
					section("heavy-lane", ({ agent }) =>
						agent.callable.some(({ name }) => name === RUN_TOOL) ? RULE : undefined,
					),
				],
			}),
		]);
	});
});
