// The lane of another machine, whose commands run through a real daemon of Pi's (pi-env) with its own limits: however a
// command ends, the next one starts only once it is gone.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { createServer, type Server as NetServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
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
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { makeThing, makeWorkspace, piEnvDaemons, Things } from "@earendil-works/pi-roam/v1/server";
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
} from "@earendil-works/pi-roam/v1/testing";
import { Lane, RUN_TOOL, SeatCommand, type SeatRow } from "../contract.ts";
import { Remote, socketOf } from "./remote/contract.ts";

type Call = Ctx<PiRoamPrincipal>;
const ROOT = fileURLToPath(new URL("../", import.meta.url));
const DAEMON = piEnvDaemons().local;

let t: TestServer;
let owner: PagePerson;
let dir: string;
let pi: WorkspaceId;
let startedAt: number;
const nets: Net[] = [];

/** The way to a machine: a daemon of its own per connection. */
class Net {
	private readonly server: NetServer;
	private readonly links = new Set<{ lost: boolean; catchUp: (() => void)[] }>();
	constructor(path: string) {
		this.server = createServer((socket) => this.join(socket)).listen(path);
	}
	/** From now on nothing passes on the connections there are, and neither end is told. New ones work. */
	lose() {
		for (const link of this.links) link.lost = true;
	}
	/** What was sent meanwhile arrives. */
	find() {
		for (const link of this.links) {
			link.lost = false;
			for (const arrive of link.catchUp.splice(0)) arrive();
		}
	}
	close() {
		this.server.close();
	}
	private join(socket: Socket) {
		const link = { lost: false, catchUp: [] as (() => void)[] };
		const pass = (arrive: () => void) => (link.lost ? link.catchUp.push(arrive) : arrive());
		socket.on("error", () => {});
		socket.once("data", (first) => {
			const at = first.indexOf("\n");
			const daemon = spawn(DAEMON!, ["serve", "--token", first.subarray(0, at).toString()], {
				stdio: ["pipe", "pipe", "ignore"],
			});
			daemon.stdin.on("error", () => {});
			daemon.stdin.write(first.subarray(at + 1));
			this.links.add(link);
			socket.on("data", (chunk) => pass(() => daemon.stdin.write(chunk)));
			socket.on("close", () => pass(() => daemon.stdin.end()));
			daemon.stdout.on("data", (chunk) => pass(() => socket.write(chunk)));
			daemon.on("exit", () => {
				this.links.delete(link);
				pass(() => socket.destroy());
			});
		});
	}
}

before(async () => {
	assert.ok(DAEMON, "Pi's daemon for this machine");
	dir = realpathSync(mkdtempSync(join(tmpdir(), "lane-far-")));
	process.env.LANE_TEST_NET = dir;
	const remote = join(dir, "remote");
	cpSync(join(ROOT, "test", "remote"), remote, { recursive: true });
	const title = "A machine of a test";
	const manifest = { name: "beowulf.test-remote", version: "1.0.0", title, description: title, icon: "computer" };
	writeFileSync(join(remote, "plugin.json"), JSON.stringify(manifest));
	const plugin = join(dir, "lane-roam");
	mkdirSync(plugin);
	for (const file of ["src", ...readdirSync(ROOT).filter((name) => /\.(ts|tsx|css|json)$/.test(name))])
		cpSync(join(ROOT, file), join(plugin, file), { recursive: true });
	for (const at of [remote, plugin]) symlinkSync(join(ROOT, "node_modules"), join(at, "node_modules"));
	startedAt = Date.now();
	t = await testServer({ plugins: [plugin, remote, TEST_MODEL_PROVIDER] }, context);
	owner = await machineOwner(t, context);
	pi = await t.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
});
after(async () => {
	await t?.close(context);
	for (const net of nets) net.close();
	if (dir) rmSync(dir, { recursive: true, force: true });
});

const asOwner = async <A>(act: (ctx: Call) => Promise<A>): Promise<A> =>
	(await t.client(owner, context)).root(act, context);

/** A new machine and what a case does with it. */
async function machineOf(name: string) {
	const by = { kind: "person", person: owner.person } as const;
	const machine = await t.host.root(async (ctx) => {
		const made = await makeThing(await ctx.get(Things, {}), Remote, { workspace: pi, name, input: {}, by }, ctx);
		return made.thing as unknown as MachineId;
	}, context);
	const net = new Net(socketOf(machine));
	nets.push(net);
	const file = (what: string) => join(dir, `${name}-${what}`);
	const line = (done: (seats: readonly SeatRow[]) => boolean) =>
		asOwner(async (ctx) =>
			until((await ctx.get(Lane, {})).seats, (all) => done(all.filter((s) => s.machine === machine)), ctx),
		);
	return {
		net,
		line,
		/** A session on the machine whose agent runs `command` in the lane. */
		run: async (what: string, command: string, timeout?: number): Promise<SessionId> => {
			const code = `const said = await tools.${RUN_TOOL}(${JSON.stringify({ command, ...(timeout && { timeout }) })})
	.then((ran) => ran.exitCode + " " + ran.output, (error) => String(error));
return said;`;
			const script = [callAnswer("codemode", { code }), "Done."];
			const provider = await testModelProvider(t, { workspace: pi, by: owner, script }, context);
			const session = await t.host.root(async (ctx) => {
				const model = { provider, model: ids.model("faux-1"), thinking: "off" } as const;
				const location = { kind: "folder", location: { machine, folder: dir } } as const;
				const args = { workspace: pi, name: `${name} ${what}`, input: { model, location }, by };
				return sessionOf((await makeWorkspace(await ctx.get(Things, {}), SessionWorkspace, args, ctx)).workspace);
			}, context);
			await asOwner(async (ctx) => {
				const things = await ctx.get(ThingsList, { workspace: session, kind: AgentKind.name, from: "" });
				const [row] = (await until(things.list, ({ rows }) => rows.length > 0, ctx)).rows;
				const { main } = await ctx.get(AgentKind.contract, { workspace: session, thing: idOf(AgentKind, row!)! });
				const conversation = (await until(main, (key) => key !== null, ctx))!;
				const send = withTicks(await ctx.get(AgentConversation, { session, conversation }), "send")!;
				await send.submit({ parts: ["Go."], whenBusy: "steer", requestId: uuidv7() }, ctx);
			});
			return session;
		},
		/** A command that notes its group in "first" and stays. */
		staying: `echo $$ > ${file("first")}; sleep 600`,
		/** Notes whether the first one's group still lives as this one starts. */
		probe: `if kill -0 -- "-$(cat ${file("first")})" 2>/dev/null; then echo both; else echo alone; fi > ${file("next")}`,
		/** Waits until a command wrote `what`; its text. */
		written: async (what: string): Promise<string> => {
			while (!existsSync(file(what)) || readFileSync(file(what), "utf8") === "") await sleep(50, context);
			return readFileSync(file(what), "utf8").trim();
		},
		isAlive: () => {
			try {
				process.kill(-Number(readFileSync(file("first"), "utf8")), 0);
				return true;
			} catch {
				return false;
			}
		},
		file,
		stopFirst: async () => {
			const [{ session, seat }] = (await line((seats) => seats[0]?.startedAt !== undefined)).filter(
				(row) => row.machine === machine,
			) as [SeatRow];
			await asOwner(async (ctx) => withTicks(await ctx.get(SeatCommand, { session, seat }), "stop")!.end({}, ctx));
		},
	};
}
const seconds = async (act: () => Promise<unknown>) => {
	const from = Date.now();
	await act();
	return (Date.now() - from) / 1000;
};

/** Longer than the wait after a start of Pi, a lost connection and the wait after it together. */
const LONG = { timeout: 240_000 };

describe("another machine", { concurrency: true, timeout: 280_000, skip: DAEMON ? false : "no daemon here" }, () => {
	it("starts none until those of a Pi before are gone, then one after the other without a wait", LONG, async () => {
		const at = await machineOf("calm");
		await at.run("one", `echo $$ > ${at.file("first")}; sleep 2`);
		await at.written("first");
		assert.ok(Date.now() - startedAt >= 45_000, "after a start of Pi");
		await at.run("two", `${at.probe}; echo $LANE_WORKERS > ${at.file("workers")}`);
		assert.ok((await seconds(async () => assert.equal(await at.written("next"), "alone"))) < 15);
		assert.match(await at.written("workers"), /^[1-9]\d*$/);
	});

	it("waits for the command of a killed worker whose connection was lost with it", LONG, async () => {
		const at = await machineOf("killed");
		const first = await at.run("one", at.staying);
		await at.written("first");
		await at.run("two", at.probe);
		await at.line((seats) => seats.length === 2);
		const worker = (await t.workers(context))[first];
		assert.ok(worker !== undefined && "pid" in worker);
		at.net.lose();
		process.kill(worker.pid, "SIGKILL");
		await at.line((seats) => seats.length === 1);
		assert.equal(at.isAlive(), true, "it runs on with its place gone");
		assert.equal(await at.written("next"), "alone");
	});

	it("lets a command live through a short loss, and the next one start right after it", LONG, async () => {
		const at = await machineOf("short");
		await at.run("one", `echo $$ > ${at.file("first")}; sleep 25; echo over > ${at.file("over")}`);
		await at.written("first");
		await at.run("two", at.probe);
		at.net.lose();
		await sleep(18_000, context);
		at.net.find();
		assert.equal(await at.written("over"), "over");
		assert.ok((await seconds(async () => assert.equal(await at.written("next"), "alone"))) < 15);
	});

	it("ends a command whose connection is lost for long before the next one starts", LONG, async () => {
		const at = await machineOf("long");
		await at.run("one", at.staying);
		await at.written("first");
		await at.run("two", at.probe);
		at.net.lose();
		await sleep(15_000, context);
		assert.equal(at.isAlive(), true);
		assert.equal(await at.written("next"), "alone");
	});

	it("waits for a command that a person stopped while its connection was lost", LONG, async () => {
		const at = await machineOf("stopped");
		await at.run("one", at.staying);
		await at.written("first");
		await at.run("two", at.probe);
		await at.line((seats) => seats.length === 2);
		at.net.lose();
		await at.stopFirst();
		await at.line((seats) => seats.length === 1);
		assert.equal(at.isAlive(), true, "the stop did not arrive");
		assert.equal(await at.written("next"), "alone");
	});

	it("ends a command that a person stops at once", LONG, async () => {
		const at = await machineOf("stop");
		await at.run("one", at.staying);
		await at.written("first");
		await at.stopFirst();
		assert.ok(
			(await seconds(async () => {
				while (at.isAlive()) await sleep(50, context);
			})) < 5,
		);
	});

	it("waits for a command that ran out of time while its connection was lost", LONG, async () => {
		const at = await machineOf("time");
		await at.run("one", at.staying, 10);
		await at.written("first");
		await at.run("two", at.probe);
		at.net.lose();
		assert.equal(await at.written("next"), "alone");
	});
});
