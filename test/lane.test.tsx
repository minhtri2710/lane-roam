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
import { COMMAND_SHOWN } from "../contract.ts";
import { LaneSection } from "../lane.tsx";
import { first, leave, obey, start, wait } from "./lane.node.ts";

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
	await nap(1000);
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
	await nap(1000);
	await at.user.click(stop);
	await waitFor(() =>
		assert.deepEqual(
			at.calls.log.filter(({ method }) => method === "end").map(({ params }) => params),
			[{ session, seat: "bob" }],
		),
	);
	await leave();
});

const nap = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const stopOf = (seat: string) =>
	document.querySelector<HTMLElement>(`[data-lane-seat="${seat}"] [data-lane-stop]`) ?? undefined;
const stopped = (at: ComponentPage) =>
	at.calls.log.filter(({ method }) => method === "end").map(({ params }) => (params as { seat: string }).seat);

/** A line whose first command runs and in which `w1`, `w2` and `w3` wait, unfolded and at rest. */
async function threeWaiting() {
	const at = await componentPage({ as: "editor" });
	const machine = await deviceOf(at);
	const session = await madeSession(at, at.team, "Session a");
	await wait(session, machine, "run", "npm test");
	await start();
	for (const seat of ["w1", "w2", "w3"]) await wait(session, machine, seat, `npm test -- ${seat}`);
	await obey();
	at.render(<LaneSection root={at.pi} />);
	await unfold(at, "3 waiting");
	await waitFor(() => assert.ok(stopOf("w3")));
	await at.loaded();
	await nap(1000);
	return at;
}

for (const pause of [0, 120, 250, 400, 700])
	it(`stops one command by a double press, ${pause} ms apart`, async () => {
		const at = await threeWaiting();
		const { x, y, width, height } = stopOf("w1")!.getBoundingClientRect();
		const press = () =>
			document
				.elementFromPoint(x + width / 2, y + height / 2)
				?.closest("button")
				?.click();
		press();
		await nap(pause);
		press();
		await nap(1200);
		assert.deepEqual(stopped(at), ["w1"]);
		press();
		await waitFor(() => assert.deepEqual(stopped(at), ["w1", "w2"]));
		await leave();
	});

it("takes no key on another X right after a stop, nor a press on an X that just moved", async () => {
	const at = await threeWaiting();
	stopOf("w1")!.click();
	stopOf("w3")!.focus();
	await at.user.keyboard("{Enter}");
	await nap(1200);
	assert.deepEqual(stopped(at), ["w1"]);
	stopOf("w3")!.focus();
	await at.user.keyboard("{Enter}");
	await waitFor(() => assert.deepEqual(stopped(at), ["w1", "w3"]));
	await nap(1200);
	const before = stopOf("w2")!.getBoundingClientRect().y;
	await first();
	await waitFor(() => assert.ok(stopOf("w2") && stopOf("w2")!.getBoundingClientRect().y !== before));
	stopOf("w2")!.click();
	await nap(1000);
	assert.deepEqual(stopped(at), ["w1", "w3"]);
	stopOf("w2")!.click();
	await waitFor(() => assert.deepEqual(stopped(at), ["w1", "w3", "w2"]));
	await leave();
});

it("shows the whole command at a press, by finger or key, and says when it is cut", async () => {
	const at = await componentPage({ as: "viewer", viewport: PHONE });
	const machine = await deviceOf(at);
	const session = await madeSession(at, at.team, "Session a");
	const full = `cd /prod && npm test -- ${"long-name ".repeat(12)}end`;
	const cut = `cd /prod && npm run ${"x".repeat(COMMAND_SHOWN)}`.slice(0, COMMAND_SHOWN - 1).concat("…");
	await wait(session, machine, "a", full);
	at.render(<LaneSection root={at.pi} />);
	const command = await at.screen.findByRole("button", { name: /^npm test/, expanded: false });
	await at.loaded();
	await at.user.click(command);
	assert.equal(command.textContent, full);
	assert.equal(command.ariaExpanded, "true");
	assert.ok(command.scrollWidth <= command.clientWidth, "all of it in sight");
	command.focus();
	await at.user.keyboard("{Enter}");
	assert.equal(command.ariaExpanded, "false");
	assert.equal(at.screen.queryByText(/Cut here/), null);
	await leave();
	await waitFor(() => assert.equal(at.screen.queryAllByText(/^Heavy lane/).length, 0));
	await wait(session, machine, "b", cut);
	const long = await at.screen.findByRole("button", { name: /^npm run/ });
	assert.match(long.textContent!, /…$/);
	assert.match(long.querySelector("code")!.title, /Cut here/);
	await at.loaded();
	await at.user.click(long);
	assert.match(long.textContent!, /^cd \/prod.*…\s*Cut here/s);
	await leave();
});

it("takes the first press on an X that came a second ago without changing the list's height", async () => {
	const at = await threeWaiting();
	const x = stopOf("w2")!;
	const [row, around] = [x.closest("li")!, x.closest("li")!.parentElement!];
	const height = around.getBoundingClientRect().height;
	around.append(row);
	assert.equal(around.getBoundingClientRect().height, height);
	await nap(1100);
	stopOf("w2")!.click();
	await waitFor(() => assert.deepEqual(stopped(at), ["w2"]));
	await leave();
});
