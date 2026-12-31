// Heavy commands of a project: who sets them, and that no agent runs one with bash outside the lane.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	type FolderPath,
	type PiRoamPrincipal,
	ThingsList,
	until,
	Workspace,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { makeWorkspace, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import {
	builtInPlugin,
	owner as machineOwner,
	type PagePerson,
	person,
	refused,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxToolCall, type Message } from "@earendil-works/pi-roam/v1/worker";
import { HeavyCommands, HeavyHere, LaneTools, RUN_TOOL } from "../contract.ts";
import { REPO_FILE } from "../src/repo.ts";
import { watched } from "../src/watched.ts";

type Call = Ctx<PiRoamPrincipal>;
const ROOT = fileURLToPath(new URL("../", import.meta.url));
const RUN = `tools.${RUN_TOOL}`;

let server: TestServer;
let h: TestHarness | undefined;
let dir: string;
let owner: PagePerson;
let pi: WorkspaceId;
let project: WorkspaceId;
const scripts = { main: [] as string[], sub: [] as string[] };

before(async () => {
	dir = realpathSync(mkdtempSync(join(tmpdir(), "lane-guard-")));
	server = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER] }, context);
	owner = await machineOwner(server, context);
	const machine = await server.host.root(async (ctx) => {
		const { thing } = await ctx.get(OneThing, { kind: ThisDevice.name });
		return (await until(thing, (id) => id !== "", within("This device", ctx))) as MachineId;
	}, context);
	h = await testHarness(
		server,
		{
			plugins: [ROOT, ...["environments", "subagents", "tools"].map(builtInPlugin)],
			settings: "agent thing",
			location: { machine, folder: dir as FolderPath },
		},
		context,
	);
	h.respond(Array.from({ length: 100 }, () => answer) as never);
	await server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		pi = await things.pi({}, ctx);
		const by = { kind: "person", person: owner.person } as const;
		project = (await makeWorkspace(things, Project, { workspace: pi, name: "App", input: { folder: dir }, by }, ctx))
			.workspace;
	}, context);
	await as(owner, async (ctx) => {
		const here = withTicks(await ctx.get(Workspace, { workspace: pi }), "move")!;
		await here.moveWorkspace({ workspace: h!.workspace, to: project }, ctx);
	});
});
after(async () => {
	await h?.close(context);
	await server?.close(context);
	if (dir) rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => writeFileSync(join(dir, "log"), ""));

const as = async <A>(who: PiRoamPrincipal | PagePerson, act: (ctx: Call) => Promise<A>): Promise<A> =>
	(await server.client(who as never, context)).root(act, context);
const log = () => readFileSync(join(dir, "log"), "utf8");

function answer({ messages }: { messages: readonly Message[] }) {
	const first = JSON.stringify(messages.find(({ role }) => role === "user"));
	const code = scripts[first.includes("You are the subagent") ? "sub" : "main"].shift();
	return code === undefined
		? fauxAssistantMessage("done")
		: fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" });
}

/** Runs `code` as the main agent's script; its last result. */
async function script(code: string) {
	scripts.main.push(code);
	await h!.ask("Go.", context);
	return h!.results().at(-1)!.text;
}
const bash = (command: string) =>
	`await tools.bash({ command: ${JSON.stringify(command)} }).then((ran) => "ran " + ran.output, (error) => String(error))`;

const set = (who: PagePerson, commands: string[], at = project) =>
	as(who, async (ctx) => {
		const edit = withTicks(await ctx.get(HeavyCommands, { project: at }), "edit");
		assert.ok(edit, "may edit");
		await edit.set({ commands }, ctx);
	});

it("holds no other command back until a person names it", async () => {
	assert.match(await script(`return ${bash("echo heavy >> log; echo out")}`), /ran out/);
	assert.equal(log(), "heavy\n");
});

it("doesn't run a heavy command with bash, says which tool does, and runs the others", async () => {
	await set(owner, [" echo   heavy ", "echo heavy", "  "]);
	for (const command of ["echo heavy >> log", "cd . && X=1 timeout 5 echo heavy >> log", watched("echo heavy >> log")])
		assert.match(await script(`return ${bash(command)}`), new RegExp(`blocked.*echo heavy.*${RUN_TOOL}`), command);
	assert.equal(log(), "");
	assert.match(await script(`return ${bash("echo 'echo heavy'; echo light")}`), /ran echo heavy/);
});

it("holds a whole suite back from the start, until a person turns that default off; no agent can", async () => {
	writeFileSync(join(dir, "package.json"), '{ "scripts": { "test": "echo suite >> log; echo" } }');
	const whole = () => script(`return ${bash("npm test")}`);
	assert.match(await whole(), new RegExp(`blocked.*npm test.*${RUN_TOOL}`));
	assert.match(await script(`return ${bash("npm test -- one.test.ts")}`), /ran .*one\.test\.ts/s);
	assert.equal(log(), "suite\n");
	const turn = (on: boolean) =>
		as(owner, async (ctx) =>
			withTicks(await ctx.get(HeavyCommands, { project }), "edit")!.turn({ id: "package-test", on }, ctx),
		);
	const viewer = await person(server, { name: "Val", in: [project], role: "viewer" }, context);
	await as(viewer, async (ctx) =>
		assert.equal(withTicks(await ctx.get(HeavyCommands, { project }), "edit"), undefined),
	);
	const agent = { kind: "agent", session: h!.session } as unknown as PiRoamPrincipal;
	await refused(as(agent, (ctx) => ctx.get(HeavyCommands, { project }) as never));
	assert.match(await whole(), /blocked/);
	await turn(false);
	assert.match(await whole(), /ran /);
	await turn(true);
	assert.match(await whole(), /blocked/);
});

it("adds what the repository's own file names, says its quick check, and takes a broken file for none", async () => {
	mkdirSync(join(dir, "repo/.pi"), { recursive: true });
	const file = join(dir, "repo", REPO_FILE);
	writeFileSync(file, '{ "quick": "echo quick", "heavy": ["echo verify"] }');
	const blocked = await script(`return ${bash("cd repo && echo verify")}`);
	assert.match(blocked, /blocked.*echo verify.*quick check is enough, with bash: echo quick/);
	assert.match(await script(`return ${bash("echo verify")}`), /ran verify/, "in another folder");
	assert.match(await script(`return ${bash("cd repo && npm test")}`), /blocked/, "the defaults stay");
	writeFileSync(file, '{ "heavy": [');
	assert.match(await script(`return ${bash("cd repo && echo verify")}`), /ran verify/);
	assert.match(
		await script(`return ${bash("cd repo && npm test")}`),
		/blocked.*lane\.json is not used: it is no JSON/,
	);
	renameSync(join(dir, "repo/.pi"), join(dir, ".pi"));
	assert.match(await script(`return ${bash("echo light")}`), /ran light/);
	assert.match(h!.sections().get("heavy-lane") ?? "", /lane\.json is not used: it is no JSON.*Tell the person/);
	rmSync(join(dir, ".pi"), { recursive: true });
});

it("lets the lane run it, and no bash call beside that one", async () => {
	const text = await script(
		`const lane = ${RUN}({ command: "echo heavy >> log; touch on; sleep 1; echo lane" });
await tools.bash({ command: "until [ -e on ]; do sleep 0.1; done; rm on" });
const beside = ${bash("echo heavy >> log")};
return [(await lane).output, beside];`,
	);
	assert.match(text, /lane/);
	assert.match(text, /blocked/);
	assert.equal(log(), "heavy\n");
});

it("holds for a subagent, also one without the lane's tool", async () => {
	const spawn = (name: string, tools: string) =>
		script(`return await tools.pi__subagents__tools__spawn(
			{ name: "${name}", task: "You are the subagent.", once: true${tools} });`);
	scripts.sub.push(`await tools.write({ path: "said", content: ${bash("echo heavy >> log")} });`);
	await spawn("ann", "");
	assert.match(readFileSync(join(dir, "said"), "utf8"), new RegExp(`Run the whole command with ${RUN_TOOL}`));
	scripts.sub.push(`await tools.write({ path: "said", content: ${bash("echo heavy >> log")} });`);
	await spawn("bob", ', tools: ["codemode", "bash", "write"]');
	assert.match(readFileSync(join(dir, "said"), "utf8"), /which you don't have/);
	assert.equal(log(), "");
});

it("lets only people who may edit the project set them, and no agent", async () => {
	const session = h!.session;
	for (const principal of [
		{ kind: "worker", session },
		{ kind: "agent", session },
	] as unknown as PiRoamPrincipal[])
		await refused(as(principal, (ctx) => ctx.get(HeavyCommands, { project }) as never));
	const viewer = await person(server, { name: "Vic", in: [project], role: "viewer" }, context);
	await as(viewer, async (ctx) => {
		const seen = await ctx.get(HeavyCommands, { project });
		assert.deepEqual(seen.commands.value, ["echo heavy"]);
		assert.equal(withTicks(seen, "edit"), undefined);
	});
	const stranger = await person(server, { name: "Sam" }, context);
	await refused(as(stranger, (ctx) => ctx.get(HeavyCommands, { project }) as never));
	// Not a project, and another session's worker.
	await refused(as(owner, (ctx) => ctx.get(HeavyCommands, { project: pi }) as never));
	const other = { kind: "worker", session: "other" } as unknown as PiRoamPrincipal;
	await refused(as(other, (ctx) => ctx.get(HeavyHere, { session }) as never));
	const editor = await person(server, { name: "Ed", in: [project] }, context);
	await set(editor, ["echo heavy", "echo big"]);
	await as(editor, async (ctx) =>
		withTicks(await ctx.get(HeavyCommands, { project }), "edit")!.turn({ id: "jest", on: false }, ctx),
	);
	await assert.rejects(set(editor, ["cd app && echo big"]), /would match nothing/);
});

it("holds also where the lane's tool is switched off", async () => {
	await as(owner, async (ctx) => {
		const { list } = await ctx.get(ThingsList, { workspace: pi, kind: LaneTools.name, from: "" });
		const [row] = (await until(list, ({ rows }) => rows.length > 0, within("the lane's tools", ctx))).rows;
		const things = await ctx.get(LaneTools.contract, { workspace: pi, thing: row!.thing as never });
		await withTicks(things, "edit")!.switchTool({ tool: "run", on: false }, ctx);
	});
	let text = "";
	do text = await script(`return ${bash("echo big >> log")}`);
	while (!text.includes("which you don't have") && text.includes("blocked"));
	assert.match(text, /which you don't have/);
	assert.equal(log(), "");
	assert.deepEqual(server.errors, []);
});

it("keeps them over a restart of Pi, and forgets them when emptied", async () => {
	await h!.close(context);
	h = undefined;
	server = await server.restart(context);
	const now = () => as(owner, async (ctx) => (await ctx.get(HeavyCommands, { project })).commands.value);
	assert.deepEqual(await now(), ["echo heavy", "echo big"]);
	assert.deepEqual(await as(owner, async (ctx) => (await ctx.get(HeavyCommands, { project })).off.value), ["jest"]);
	await set(owner, []);
	assert.deepEqual(await now(), []);
});
