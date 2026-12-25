// The line on a server, its seats held by stand-ins of the sessions' workers: whose seat is whose.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	type PiRoamPrincipal,
	type SessionId,
	sessionOf,
	until,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	owner as machineOwner,
	type PagePerson,
	type TestServer,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { Seat, SeatCommand } from "../contract.ts";

type Call = Ctx<PiRoamPrincipal>;
const ROOT = fileURLToPath(new URL("../", import.meta.url));

let t: TestServer;
let owner: PagePerson;
let dir: string;
let plugin: string;

before(async () => {
	dir = realpathSync(mkdtempSync(join(tmpdir(), "lane-seats-")));
	// A copy, so that a test may change it.
	plugin = join(dir, "lane-roam");
	for (const file of ["src", ...readdirSync(ROOT).filter((name) => /\.(ts|tsx|css|json)$/.test(name))])
		cpSync(join(ROOT, file), join(plugin, file), { recursive: true });
	symlinkSync(join(ROOT, "node_modules"), join(plugin, "node_modules"));
	t = await testServer({ plugins: [plugin] }, context);
	owner = await machineOwner(t, context);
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
const hold = (session: SessionId, seat: string, ctx: Call) =>
	ctx.get(Seat, { session, machine: "machine" as MachineId, seat, command: seat });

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
