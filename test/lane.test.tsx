// The line in the rail in a page of a real browser on a real Pi, its seats held by stand-ins of the sessions' workers: who
// runs, who waits, what a person may see and stop.
import assert from "node:assert/strict";
import { it } from "node:test";
import { type Source, sessionOf, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ids, PHONE } from "@earendil-works/pi-roam/v1/testing";
import { type ComponentPage, componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor } from "@testing-library/dom";
import { LaneSection } from "../lane.tsx";
import { leave, start, wait } from "./lane.node.ts";

const BY: Source = { kind: "plugin", plugin: ids.plugin("test.maker") };

async function madeSession(page: ComponentPage, workspace: WorkspaceId, name: string) {
	const input = { model: null };
	return sessionOf(await page.things.makeWorkspace({ kind: SessionWorkspace.name, workspace, name, input, by: BY }))!;
}

async function deviceOf(page: ComponentPage) {
	const things = await page.things.placesIn(page.pi);
	return things.find(({ kind }) => kind === ThisDevice.name)!.thing as MachineId;
}

/** Opens those waiting, once the rows above are loaded and no longer move them. */
async function unfold(at: ComponentPage, name: string) {
	const fold = await at.screen.findByRole("button", { name });
	await at.loaded();
	await at.user.click(fold);
}

it("shows who runs and who waits, and stops one", async () => {
	const at = await componentPage({ as: "editor" });
	const machine = await deviceOf(at);
	const a = await madeSession(at, at.team, "Session a");
	const b = await madeSession(at, at.team, "Session b");
	await wait(a, machine, "a", "npm test");
	assert.equal(await start(), true);
	await wait(b, machine, "b", "npm run build");
	at.render(<LaneSection root={at.pi} />);
	assert.ok(await at.screen.findByRole("link", { name: "Session a" }));
	assert.ok(await at.screen.findByText("Running, under 1 min"));
	assert.equal(at.screen.queryByText("npm run build"), null);
	await unfold(at, "1 waiting");
	assert.ok(await at.screen.findByText("npm run build"));
	assert.ok(at.screen.getByText("#1 in line"));
	assert.equal(at.screen.getAllByText(/^Heavy lane/).length, 1);
	const stop = await at.screen.findByRole("button", { name: "Stop npm test" });
	await at.loaded();
	await at.user.click(stop);
	await at.screen.findByText("Stopping");
	assert.deepEqual(
		at.calls.log.filter(({ method }) => method === "end").map(({ params }) => params),
		[{ session: a, seat: "a" }],
	);
	await leave();
	await waitFor(() => assert.equal(at.screen.queryAllByText(/^Heavy lane/).length, 0));
});

it("names no session a person can't see, and gives a reader no stop", async () => {
	const at = await componentPage({ as: "viewer" });
	const machine = await deviceOf(at);
	await wait(await madeSession(at, at.team, "Session a"), machine, "a", "npm test");
	await wait(await madeSession(at, at.pi, "Session hidden"), machine, "hidden", "npm run build", "secret");
	at.render(<LaneSection root={at.pi} />);
	await unfold(at, "1 waiting");
	assert.ok(await at.screen.findByText("A session you can't see"));
	assert.ok(await at.screen.findByText("npm test"));
	await at.loaded();
	assert.deepEqual(
		at.screen.getAllByRole("link").map((link: HTMLElement) => link.textContent),
		["Session a"],
	);
	assert.equal(at.screen.queryAllByText("npm run build").length, 0);
	assert.equal(at.screen.queryAllByText("secret").length, 0);
	assert.equal(at.screen.queryAllByRole("button", { name: /^Stop/ }).length, 0);
	await leave();
});

it("tells the runs of one session apart: whose each is, and the command without its start", async () => {
	const at = await componentPage({ as: "editor", viewport: PHONE });
	const machine = await deviceOf(at);
	const session = await madeSession(at, at.team, "Session a");
	const full = "cd /Users/x/Work/clone-1 && caffeinate -i npm test";
	await wait(session, machine, "main", full);
	for (const agent of ["ann", "bob"]) await wait(session, machine, agent, `${full} -- ${agent}`, agent);
	at.render(<LaneSection root={at.pi} />);
	assert.equal((await at.screen.findByText("npm test")).title, full);
	await unfold(at, "2 waiting");
	assert.ok(await at.screen.findByText("ann"));
	assert.equal((await at.screen.findByText("npm test -- bob")).title, `${full} -- bob`);
	const stop = await at.screen.findByRole("button", { name: "Stop bob: npm test -- bob" });
	await at.loaded();
	for (const target of [...at.screen.getAllByRole("button"), ...at.screen.getAllByRole("link")]) {
		const { height } = target.getBoundingClientRect();
		assert.ok(height >= 44, `${target.ariaLabel ?? target.textContent}: ${height}`);
	}
	assert.ok(stop.getBoundingClientRect().width >= 44);
	await at.user.click(stop);
	await waitFor(() =>
		assert.deepEqual(
			at.calls.log.filter(({ method }) => method === "end").map(({ params }) => params),
			[{ session, seat: "bob" }],
		),
	);
	await leave();
});
