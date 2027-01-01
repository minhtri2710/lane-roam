// The lane between two sessions with real worker processes: a person sees and stops, a killed worker and a restart of
// Pi free it, and no command of a lost worker goes on.
import assert from "node:assert/strict";
import {
	appendFileSync,
	cpSync,
	existsSync,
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
	BACKGROUND_CONTEXT as context,
	idOf,
	type PiRoamPrincipal,
	type SessionId,
	sessionOf,
	sleep,
	ThingsList,
	until,
	uuidv7,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	callAnswer,
	ids,
	owner as machineOwner,
	type PagePerson,
	TEST_MODEL_PROVIDER,
	type TestServer,
	testModelProvider,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { HeavyCommands, Lane, RUN_TOOL, SeatCommand, type SeatRow } from "../contract.ts";

type Call = Ctx<PiRoamPrincipal>;
const ROOT = fileURLToPath(new URL("../", import.meta.url));

let t: TestServer;
let owner: PagePerson;
let dir: string;
let plugin: string;

before(async () => {
	dir = realpathSync(mkdtempSync(join(tmpdir(), "lane-workers-")));
	// A copy, so that a test may change it.
	plugin = join(dir, "lane-roam");
	for (const file of ["src", ...readdirSync(ROOT).filter((name) => /\.(ts|tsx|css|json)$/.test(name))])
		cpSync(join(ROOT, file), join(plugin, file), { recursive: true });
	symlinkSync(join(ROOT, "node_modules"), join(plugin, "node_modules"));
	t = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, context);
	owner = await machineOwner(t, context);
});
after(async () => {
	await t?.close(context);
	if (dir) rmSync(dir, { recursive: true, force: true });
});

async function asOwner<A>(act: (ctx: Call) => Promise<A>): Promise<A> {
	return (await t.client(owner, context)).root(act, context);
}

/** A new session whose agent runs `command` in the lane once asked. */
async function sessionRunning(name: string, command: string, at?: WorkspaceId): Promise<SessionId> {
	const by = { kind: "person", person: owner.person } as const;
	const pi = await t.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
	const code = `return await tools.${RUN_TOOL}({ command: ${JSON.stringify(command)} });`;
	const provider = await testModelProvider(
		t,
		{ workspace: pi, by: owner, script: [callAnswer("codemode", { code }), "Done."] },
		context,
	);
	const session = await t.host.root(async (ctx) => {
		const model = { provider, model: ids.model("faux-1"), thinking: "off" } as const;
		const args = { workspace: at ?? pi, name, input: { model }, by };
		return sessionOf((await makeWorkspace(await ctx.get(Things, {}), SessionWorkspace, args, ctx)).workspace);
	}, context);
	await asOwner(async (ctx) => {
		const send = withTicks(await conversationOf(session, ctx), "send")!;
		await send.submit({ parts: ["Go."], whenBusy: "steer", requestId: uuidv7() }, ctx);
	});
	return session;
}

async function conversationOf(session: SessionId, ctx: Call) {
	const things = await ctx.get(ThingsList, { workspace: session, kind: AgentKind.name, from: "" });
	const [row] = (await until(things.list, ({ rows }) => rows.length > 0, within("the agent", ctx))).rows;
	const { main } = await ctx.get(AgentKind.contract, { workspace: session, thing: idOf(AgentKind, row!)! });
	const conversation = (await until(main, (key) => key !== null, within("the conversation", ctx)))!;
	return ctx.get(AgentConversation, { session, conversation });
}

/** Waits until a person sees the lane as `done` wants it. */
const lane = (what: string, done: (seats: readonly SeatRow[]) => boolean) =>
	asOwner(async (ctx) => {
		const { seats } = await ctx.get(Lane, {});
		return until(seats, done, within(what, ctx));
	});
const runs = (session: SessionId) => (seats: readonly SeatRow[]) =>
	seats[0]?.session === session && seats[0].startedAt !== undefined;

/** Waits until a command wrote `file`; its text. */
async function written(file: string): Promise<string> {
	while (!existsSync(join(dir, file)) || readFileSync(join(dir, file), "utf8") === "") await sleep(50, context);
	return readFileSync(join(dir, file), "utf8");
}

/** Stops the command that runs, as a person who may stop its session, and waits until the lane is empty. */
async function stop() {
	const [{ session, seat }] = (await lane("a holder", (seats) => seats.length > 0)) as [SeatRow];
	await asOwner(async (ctx) => {
		const ref = await ctx.get(SeatCommand, { session, seat });
		await withTicks(ref, "stop")!.end({}, ctx);
	});
	await lane("the lane without it", (seats) => seats.every((row) => row.seat !== seat));
}

/** A command that notes its shell's pid in `file` and stays. */
const staying = (file: string) => `echo $$ > ${dir}/${file}; sleep 300; echo over`;
const alive = async (file: string) => {
	const pid = Number(await written(file));
	assert.ok(pid > 1);
	try {
		process.kill(-pid, 0);
		return true;
	} catch {
		return false;
	}
};

it("frees the lane of a killed worker once its command is gone, and lets a person stop one", async () => {
	const first = await sessionRunning("First", staying("first"));
	await lane("the first runs", runs(first));
	// The second notes whether the first's command still lives as it starts.
	const probe = `kill -0 -- "-$(cat ${dir}/first)" 2>/dev/null && echo both > ${dir}/both || echo alone > ${dir}/both`;
	const second = await sessionRunning("Second", `${probe}; ${staying("second")}`);
	const [, waiting] = await lane("the second waits", (seats) => seats.length === 2);
	assert.deepEqual([waiting!.session, waiting!.ahead, waiting!.startedAt], [second, 1, undefined]);
	assert.equal(await alive("first"), true);

	const worker = (await t.workers(context))[first];
	assert.ok(worker !== undefined && "pid" in worker);
	process.kill(worker.pid, "SIGKILL");
	const [now] = await lane("the second runs", runs(second));
	assert.equal(await alive("first"), false);

	assert.equal(await written("both"), "alone\n");
	assert.equal(await alive("second"), true);

	await asOwner(async (ctx) => {
		const ref = await ctx.get(SeatCommand, { session: second, seat: now!.seat });
		const { command } = withTicks(ref, "read")!;
		assert.match(await until(command, (text) => text !== "", within("the command", ctx)), /kill -0/);
		await withTicks(ref, "stop")!.end({}, ctx);
	});
	await lane("the lane empty", (seats) => seats.length === 0);
	while (await alive("second")) await sleep(50, context);
});

it("is free after a restart of Pi, with the old command gone", async () => {
	const before = await sessionRunning("Before", staying("before"));
	await lane("it runs", runs(before));
	assert.equal(await alive("before"), true);
	t = await t.restart(context);
	const later = await sessionRunning("Later", staying("later"));
	await lane("the next runs", (seats) => seats.length === 1 && runs(later)(seats));
	assert.equal(await alive("before"), false);
	await stop();
});

it("frees the lane when the agent is stopped", async () => {
	const session = await sessionRunning("Stopped", staying("stopped"));
	await lane("it runs", runs(session));
	assert.equal(await alive("stopped"), true);
	await asOwner(async (ctx) => withTicks(await conversationOf(session, ctx), "stop")!.abort(ctx));
	await lane("the lane empty", (seats) => seats.length === 0);
	while (await alive("stopped")) await sleep(50, context);
});

it("keeps the place of a running command when an update lost the marks", async () => {
	const runner = await sessionRunning("Runner", staying("runner"));
	const [held] = await lane("it runs", runs(runner));
	assert.equal(await alive("runner"), true);
	const next = await sessionRunning("Next", staying("next"));
	await lane("the next waits", (seats) => seats.length === 2);
	// As an update from a version that kept no marks does.
	const file = join(plugin, "server.ts");
	const code = readFileSync(file, "utf8");
	assert.match(code, /document\("marks"/);
	writeFileSync(file, code.replace('document("marks"', 'document("marks-anew"'));
	await t.apply(context);
	// Who runs is lost: the worker says it again.
	const seats = await lane("it runs again", (now) => {
		const [first] = now;
		return first?.startedAt !== undefined && first.startedAt !== held!.startedAt;
	});
	assert.deepEqual(
		seats.map(({ session, ahead }) => [session, ahead]),
		[
			[runner, 0],
			[next, 1],
		],
	);
	assert.equal(existsSync(join(dir, "next")), false);
	await stop();
	assert.equal(await alive("next"), true);
	assert.equal(await alive("runner"), false);
	await stop();
	assert.deepEqual(t.errors, []);
});

it("runs a project's heavy command whose call waited over an update", async () => {
	const by = { kind: "person", person: owner.person } as const;
	const project = await t.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const args = { workspace: await things.pi({}, ctx), name: "App", input: { folder: dir }, by };
		return (await makeWorkspace(things, Project, args, ctx)).workspace;
	}, context);
	await asOwner(async (ctx) => {
		const edit = withTicks(await ctx.get(HeavyCommands, { project }), "edit")!;
		await edit.set({ commands: ["echo heavy"] }, ctx);
	});
	const holder = await sessionRunning("Holder", staying("holder"));
	await lane("it runs", runs(holder));
	await sessionRunning("Heavy", `echo heavy > ${dir}/heavy`, project);
	await lane("the heavy one waits", (seats) => seats.length === 2);
	appendFileSync(join(plugin, "worker.ts"), "\nexport const anew = 1;\n");
	await t.apply(context);
	await stop();
	assert.equal(await written("heavy"), "heavy\n");
	assert.deepEqual(t.errors, []);
});
