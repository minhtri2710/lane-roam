// The line in the rail on page stand-ins: who runs, who waits, what a person may see and stop.
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context, epochNow, type SessionId } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns, standInValue } from "@earendil-works/pi-roam/v1/testing/page";
import { waitFor } from "@testing-library/dom";
import { Lane, SeatCommand, type SeatRow } from "../contract.ts";
import { LaneSection } from "../lane.tsx";

const pi = ids.workspace("pi");
const machine = "machine" as MachineId;
const COMMANDS: Record<string, string> = { a: "npm test", b: "npm run build" };
const seat = (name: string, ahead: number, more: Partial<SeatRow> = {}): SeatRow => ({
	seat: name,
	session: ids.workspace(name) as unknown as SessionId,
	machine,
	ahead,
	stopped: false,
	...more,
});

let page: PageStandIns | undefined;
afterEach(() => page?.close(context));

async function opened(rows: SeatRow[], ticks: ("read" | "stop")[]) {
	const seats = standInValue(rows);
	page = await pageStandIns(
		{
			builtIns: ["things"],
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Pi",
				children: ["a", "b"].map((name) => ({
					workspace: ids.workspace(name),
					kind: ids.kind("pi.sessions.session"),
					name: `Session ${name}`,
				})),
			},
			serve: [
				{
					serve: (host) =>
						host.serve(Lane, (_params, _principal, _admitted, self) => ({ seats: seats.watch(self) }), {
							admit: () => constant(allow({})),
						}),
				},
				{
					serve: (host, calls) =>
						host.serve(
							SeatCommand,
							(params, _principal, _admitted, self) => ({
								command: () => self.derive([], () => COMMANDS[params.seat] ?? ""),
								end: async (args, ctx) =>
									calls.answer({ contract: SeatCommand.name, params, method: "end", args }, ctx) as never,
							}),
							{ admit: () => constant(allow({ granted: ticks })) },
						),
				},
			],
			answers: () => null,
		},
		context,
	);
	page.render(<LaneSection root={pi} />);
	return { page, seats };
}

it("shows who runs and who waits, and stops one", async () => {
	const { page: at, seats } = await opened([seat("a", 0, { startedAt: epochNow() }), seat("b", 1)], ["read", "stop"]);
	assert.ok(await at.screen.findByRole("link", { name: "Session a" }));
	assert.ok(await at.screen.findByText("npm run build"));
	assert.ok(at.screen.getByText("Running, under 1 min"));
	assert.ok(at.screen.getByText("#1 in line"));
	await at.user.click(await at.screen.findByRole("button", { name: "Stop npm test" }));
	await waitFor(() =>
		assert.deepEqual(
			at.log.calls.filter(({ method }) => method === "end").map(({ params }) => (params as { seat: string }).seat),
			["a"],
		),
	);
	seats.set([]);
	await waitFor(() => assert.equal(at.screen.queryAllByText("Heavy lane").length, 0));
	assert.deepEqual(at.errors, []);
});

it("names no session a person can't see, and gives a reader no stop", async () => {
	const { page: at } = await opened([seat("a", 0), seat("hidden", 1)], ["read"]);
	assert.ok(await at.screen.findByText("A session you can't see"));
	assert.ok(await at.screen.findByText("npm test"));
	assert.equal(at.screen.queryAllByRole("button").length, 0);
});
