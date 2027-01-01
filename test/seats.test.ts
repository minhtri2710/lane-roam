// The line on a server, its seats held by stand-ins of the sessions' workers: whose seat is whose, and who may start
// while the server's part is loaded anew.
import assert from "node:assert/strict";
import {
	appendFileSync,
	cpSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	type Ctx,
	constant,
	BACKGROUND_CONTEXT as context,
	type PiRoamPrincipal,
	type SessionId,
	sessionOf,
	sleep,
	until,
	withCancel,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { makeWorkspace, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	owner as machineOwner,
	type PagePerson,
	type TestServer,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { Seat, SeatCommand, SeatOver } from "../contract.ts";
import { byReader } from "../server.ts";
import { turnOf } from "../src/run.ts";

type Call = Ctx<PiRoamPrincipal>;
const ROOT = fileURLToPath(new URL("../", import.meta.url));

let t: TestServer;
let owner: PagePerson;
let dir: string;
let plugin: string;
let machine: MachineId;

before(async () => {
	dir = realpathSync(mkdtempSync(join(tmpdir(), "lane-seats-")));
	// A copy, so that a test may change it.
	plugin = join(dir, "lane-roam");
	for (const file of ["src", ...readdirSync(ROOT).filter((name) => /\.(ts|tsx|css|json)$/.test(name))])
		cpSync(join(ROOT, file), join(plugin, file), { recursive: true });
	symlinkSync(join(ROOT, "node_modules"), join(plugin, "node_modules"));
	t = await testServer({ plugins: [plugin] }, context);
	owner = await machineOwner(t, context);
	machine = await t.host.root(async (ctx) => {
		const { thing } = await ctx.get(OneThing, { kind: ThisDevice.name });
		return (await until(thing, (id) => id !== "", within("This device", ctx))) as MachineId;
	}, context);
});
after(async () => {
	await t?.close(context);
	if (dir) rmSync(dir, { recursive: true, force: true });
});

function madeSession(name: string): Promise<SessionId> {
	const by = { kind: "person", person: owner.person } as const;
	return t.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const args = { workspace: await things.pi({}, ctx), name, input: { model: null }, by };
		return sessionOf((await makeWorkspace(things, SessionWorkspace, args, ctx)).workspace);
	}, context);
}

/** Runs `act` as `session`'s worker would, on a link of its own. */
const asWorker = async <A>(session: SessionId, act: (ctx: Call) => Promise<A>): Promise<A> =>
	(await t.client({ kind: "worker", session } as never, context)).root(act, context);
const hold = (session: SessionId, seat: string, ctx: Call, on = machine) =>
	ctx.get(Seat, { session, machine: on, seat, command: seat });

/** Loads the server's part anew without the document it kept, as an update from a version that had none does. */
function forget(name: "marks" | "remote") {
	const file = join(plugin, "server.ts");
	const code = readFileSync(file, "utf8");
	assert.ok(code.includes(`document("${name}"`));
	writeFileSync(file, code.replace(`document("${name}"`, `document("${name}-anew"`));
}

it("gives the subagent's name only to a person who may read the session", () => {
	const admitted = (principal: object, answer: { agentThing: string; ticks: string[] } | null) => {
		const self = {
			get: () => ({ answer: constant(answer) }),
			derive: ([given]: [{ value: unknown }], from: (values: unknown[]) => unknown) =>
				constant(from([given.value]) as never),
		};
		const admission = byReader({ session: "s", seat: "a" } as never, principal as never, self as never);
		return JSON.stringify((admission as { value: unknown }).value);
	};
	const someone = { kind: "person", person: "p" };
	assert.match(admitted(someone, { agentThing: "t", ticks: ["read"] }), /"granted":\["read"\]/);
	assert.match(admitted(someone, { agentThing: "t", ticks: ["stop", "send"] }), /"granted":\[\]/);
	assert.match(admitted(someone, null), /no access/);
	assert.match(admitted({ kind: "worker", session: "s" }, { agentThing: "t", ticks: ["read"] }), /people only/);
});

it("keeps the seats of two sessions apart that chose the same id", async () => {
	const [one, two] = [await madeSession("One"), await madeSession("Two")];
	await asWorker(one, (first) =>
		asWorker(two, async (second) => {
			const running = await hold(one, "same", first);
			assert.equal(await running.start({}, first), true);
			const waiting = await hold(two, "same", second);
			await until(waiting.turn, ({ ahead, started }) => ahead === 1 && !started, within("its own place", second));
			assert.equal(await waiting.start({}, second), false);
			await (await t.client(owner, context)).root(async (ctx) => {
				await withTicks(await ctx.get(SeatCommand, { session: two, seat: "same" }), "stop")!.end({}, ctx);
			}, context);
			await until(waiting.turn, ({ stopped }) => stopped, within("the stop", second));
			assert.deepEqual(running.turn.value, { ahead: 0, started: true, stopped: false });
		}),
	);
});

it("lets no one start beside a stopped command that still holds its seat", async () => {
	const [one, two] = [await madeSession("Stopped"), await madeSession("After")];
	await asWorker(one, (first) =>
		asWorker(two, async (second) => {
			const held = await hold(one, "stopped", first);
			assert.equal(await held.start({}, first), true);
			const next = await hold(two, "after", second);
			await (await t.client(owner, context)).root(async (ctx) => {
				await withTicks(await ctx.get(SeatCommand, { session: one, seat: "stopped" }), "stop")!.end({}, ctx);
			}, context);
			await until(held.turn, ({ stopped }) => stopped, within("the stop", first));
			assert.equal(await next.start({}, second), false);
			held.release();
			const from = Date.now();
			await until(next.turn, ({ ahead }) => ahead === 0, within("its turn", second));
			assert.ok(Date.now() - from < 5000, "on this machine none waits as on another");
			assert.equal(await next.start({}, second), true);
		}),
	);
});

it("lets no command start that a person stopped while it waited", async () => {
	const one = await madeSession("Never");
	await asWorker(one, async (ctx) => {
		const held = await hold(one, "never", ctx);
		await (await t.client(owner, context)).root(async (person) => {
			await withTicks(await person.get(SeatCommand, { session: one, seat: "never" }), "stop")!.end({}, person);
		}, context);
		await until(held.turn, ({ stopped }) => stopped, within("the stop", ctx));
		assert.equal(await held.start({}, ctx), false);
	});
});

it("forgets that a command ran once it is gone and another started", async () => {
	const [one, two] = [await madeSession("Gone"), await madeSession("Later")];
	await asWorker(one, (first) =>
		asWorker(two, async (second) => {
			const held = await hold(one, "gone", first);
			assert.equal(await held.start({}, first), true);
			const next = await hold(two, "later", second);
			held.release();
			await until(next.turn, ({ ahead }) => ahead === 0, within("its turn", second));
			assert.equal(await next.start({}, second), true);
			const back = await hold(one, "gone", first);
			await until(back.turn, ({ ahead }) => ahead === 1, within("its place behind", first));
			assert.equal(back.turn.value.started, false);
			assert.equal(await back.start({}, first), false);
		}),
	);
});

it("lets no one start beside the one that runs, however long that one says nothing after a reload", async () => {
	const [one, two] = [await madeSession("Silent"), await madeSession("Next")];
	await asWorker(one, (first) =>
		asWorker(two, async (second) => {
			const held = await hold(one, "silent", first);
			assert.equal(await held.start({}, first), true);
			const next = await hold(two, "next", second);
			// A link that was lost for a moment: the seat comes back behind the other.
			held.release();
			const back = await hold(one, "silent", first);
			await until(back.turn, ({ started }) => started, within("its mark", first));
			let taken = false;
			const taking = turnOf(next, async () => {}, second).then(() => {
				taken = true;
			});
			appendFileSync(join(plugin, "server.ts"), "\nexport const silent = 1;\n");
			await t.apply(context);
			await sleep(12_000, context);
			assert.equal(taken, false);
			back.release();
			await taking;
		}),
	);
	assert.deepEqual(t.errors, []);
});

it("lets no one start after an update that lost the marks before the one that runs could say so", async () => {
	const [one, two] = [await madeSession("Runs"), await madeSession("Waits")];
	await asWorker(one, (first) =>
		asWorker(two, async (second) => {
			const held = await hold(one, "runs", first);
			assert.equal(await held.start({}, first), true);
			const next = await hold(two, "waits", second);
			// A link that was lost for a moment: the seat comes back behind the other.
			held.release();
			const back = await hold(one, "runs", first);
			await until(back.turn, ({ started }) => started, within("its mark", first));
			const waiting = withCancel(second);
			let taken = false;
			const taking = turnOf(next, async () => {}, waiting.context as Call).then(
				() => {
					taken = true;
				},
				() => {},
			);
			forget("marks");
			const applied = t.apply(context);
			await until(back.turn, ({ started }) => !started, within("the reload", first));
			await sleep(3000, context);
			assert.equal(taken, false);
			assert.equal(await back.start({}, first), true);
			await applied;
			await sleep(5000, context);
			assert.equal(taken, false);
			back.release();
			await taking;
			assert.equal(taken, true);
			waiting.cancel();
		}),
	);
	assert.deepEqual(t.errors, []);
});

it("keeps the place on another machine of a command that an older version started, until it is surely over", async () => {
	const [one, two] = [await madeSession("Older"), await madeSession("Newer")];
	const far = "far" as MachineId;
	await asWorker(one, (first) =>
		asWorker(two, async (second) => {
			const held = await hold(one, "older", first, far);
			await until(held.turn, ({ ahead }) => ahead === 0, within("the wait after a start of Pi", first));
			assert.equal(await held.start({}, first), true);
			const next = await hold(two, "newer", second, far);
			let taken = false;
			const taking = turnOf(next, async () => {}, second).then(() => {
				taken = true;
			});
			forget("remote");
			await t.apply(context);
			// Longer than the wait after an update: only what the server took over keeps the place.
			await sleep(50_000, context);
			held.release();
			await sleep(5000, context);
			assert.equal(taken, false);
			assert.equal(await next.start({}, second), false);
			await (await first.get(SeatOver, { session: one, seat: "older" })).over({}, first);
			await taking;
		}),
	);
	assert.deepEqual(t.errors, []);
});
