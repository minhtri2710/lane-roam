// One session's agent and its subagents in the lane: the order, what a run answers, and that every end frees it.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	BACKGROUND_CONTEXT as context,
	epochNow,
	type FolderPath,
	type PiRoamPrincipal,
	sleep,
	until,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import {
	builtInPlugin,
	owner,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxToolCall, type Message } from "@earendil-works/pi-roam/v1/worker";
import { Lane, Passed, RUN_TOOL, SeatAgent } from "../contract.ts";
import { COUNTS_MS } from "../src/passed.ts";
import { REPO_FILE } from "../src/repo.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const RUN = `tools.${RUN_TOOL}`;
/** Commits without the settings and hooks of whoever runs the tests. */
const PLAIN = ["-c", "user.name=a", "-c", "user.email=a@b", "-c", "core.hooksPath=/dev/null"];

let server: TestServer;
let h: TestHarness;
let dir: string;
let gate: string;
/** The next scripts of the main agent and of the subagent. */
const scripts = { main: [] as string[], sub: [] as string[] };

before(async () => {
	dir = realpathSync(mkdtempSync(join(tmpdir(), "lane-")));
	gate = realpathSync(mkdtempSync(join(tmpdir(), "lane-gate-")));
	copyFileSync(join(ROOT, "test", "bash-gate.worker.ts"), join(gate, "worker.ts"));
	const manifest = {
		name: "beowulf.test-bash-gate",
		version: "1.0.0",
		title: "Gate",
		description: "A gate.",
		icon: "lock",
	};
	writeFileSync(join(gate, "plugin.json"), JSON.stringify(manifest));
	server = await testServer({ plugins: [ROOT, gate, TEST_MODEL_PROVIDER] }, context);
	const machine = await server.host.root(async (ctx) => {
		const { thing } = await ctx.get(OneThing, { kind: ThisDevice.name });
		return (await until(thing, (id) => id !== "", within("This device", ctx))) as MachineId;
	}, context);
	h = await testHarness(
		server,
		{
			plugins: [ROOT, gate, ...["environments", "subagents", "tools"].map(builtInPlugin)],
			settings: "agent thing",
			location: { machine, folder: dir as FolderPath },
		},
		context,
	);
	h.respond(Array.from({ length: 100 }, () => answer) as never);
});
after(async () => {
	await h?.close(context);
	await server?.close(context);
	for (const made of [dir, gate]) if (made) rmSync(made, { recursive: true, force: true });
});
beforeEach(() => writeFileSync(join(dir, "log"), ""));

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
	await h.ask("Go.", context);
	const result = h.results().at(-1)!;
	assert.equal(result.isError, false, result.text);
	return result;
}
const log = () => readFileSync(join(dir, "log"), "utf8").trim().split("\n");
const noted = (name: string) => `echo +${name} >> log; sleep 0.5; echo -${name} >> log`;

it("runs one command at a time in the order asked, and answers what bash answers", async () => {
	const names = ["a", "b", "c"];
	const { text } = await script(
		`return await Promise.all(${JSON.stringify(names)}.map((n) =>
			${RUN}({ command: "echo +" + n + " >> log; sleep 0.5; echo -" + n + " >> log; echo out-" + n })));`,
	);
	assert.deepEqual(log(), ["+a", "-a", "+b", "-b", "+c", "-c"]);
	assert.match(text, /out-a[\s\S]*out-b[\s\S]*out-c/);
	assert.match(text, /"exitCode": ?0/);
});

it("goes on after a command that fails, runs out of time, is blocked, or waits for its own jobs", async () => {
	const { text } = await script(
		`const said = [];
for (const args of [
	{ command: "echo broken; exit 3" },
	{ command: "sleep 60", timeout: 1 },
	{ command: "echo gated" },
	{ command: "sleep 0.1 & wait; echo waited" },
]) said.push(await ${RUN}(args).then((ran) => ran.exitCode + " " + ran.output, (error) => String(error)));
return said;`,
	);
	assert.match(text, /3 broken/);
	assert.match(text, /timed out after 1 seconds/);
	assert.match(text, /the test gate says no/);
	assert.match(text, /0 waited/);
});

it("takes turns with a subagent", async () => {
	scripts.sub.push(`await ${RUN}({ command: "${noted("sub")}" });`);
	await script(
		`await tools.pi__subagents__tools__spawn({ name: "sub", task: "You are the subagent." });
await ${RUN}({ command: "${noted("main1")}" });
await ${RUN}({ command: "${noted("main2")}" });`,
	);
	while (log().length < 6) await sleep(50, context);
	const lines = log();
	for (let i = 0; i < lines.length; i += 2) assert.equal(lines[i]!.slice(1), lines[i + 1]!.slice(1), lines.join(" "));
	assert.deepEqual(server.errors, []);
});

it("tells people which subagent a run is", async () => {
	const person = await server.client(await owner(server, context), context);
	scripts.sub.push(`await ${RUN}({ command: "sleep 3" });`);
	const main = script(
		`await tools.pi__subagents__tools__spawn({ name: "ann", task: "You are the subagent." });
await ${RUN}({ command: "sleep 3" });`,
	);
	await person.root(async (ctx) => {
		const { seats } = await ctx.get(Lane, {});
		const both = await until(seats, (rows) => rows.length === 2, within("both in line", ctx));
		const said = both.map(async ({ session, seat }) => {
			const { agent } = withTicks(await ctx.get(SeatAgent, { session, seat }), "read")!;
			return agent;
		});
		const agents = await Promise.all(said);
		await until(agents[0]!, (name) => name === "ann" || agents[1]!.value === "ann", within("its name", ctx));
		assert.deepEqual(agents.map(({ value }) => value).sort(), ["", "ann"]);
	}, context);
	await main;
});

it("tells agents when to use it", () => {
	assert.match(
		h.sections().get("heavy-lane") ?? "",
		new RegExp(`whole test suites.*${RUN_TOOL}.*once, before a merge`),
	);
});

it("lets a pass count again only for a command the repository names, while nothing changed", async () => {
	const repo = join(dir, "repo");
	mkdirSync(join(repo, ".pi"), { recursive: true });
	execFileSync("git", ["init", "-q", repo]);
	const inRepo = (path: string, text: string) => writeFileSync(join(repo, path), text);
	inRepo("a.ts", "one");
	// It notes its runs outside the repository, and does what "how" says.
	const runs = join(gate, "runs");
	writeFileSync(runs, "");
	inRepo("suite.sh", `echo run >> ${runs}; echo output; . ./how`);
	inRepo("how", "true");
	inRepo(REPO_FILE, '{ "reuse": ["sh suite.sh"] }');
	execFileSync("git", ["add", "."], { cwd: repo });
	execFileSync("git", [...PLAIN, "commit", "-qm", "a"], { cwd: repo });
	const lane = async (args: object = {}) => {
		const call = JSON.stringify({ command: "cd repo && sh suite.sh", ...args });
		const { text } = await script(`return await ${RUN}(${call})
	.then((ran) => "exit " + ran.exitCode + ": " + ran.output + (ran.notes ?? ""), (error) => String(error));`);
		return text;
	};
	const count = () => readFileSync(runs, "utf8").split("\n").length - 1;
	const runsNow = async (what: string, args?: object) => {
		const before = count();
		const said = await lane(args);
		assert.equal(count(), before + 1, `${what}: ${said}`);
		assert.doesNotMatch(said, /EARLIER/, what);
		return said;
	};
	const countsAgain = async () => {
		const before = count();
		const said = await lane();
		assert.equal(count(), before, said);
		assert.match(
			said,
			/exit 0: Not run now\. This is an EARLIER result: "sh suite\.sh" passed here at 20\d\d-.*fresh: true/,
		);
		assert.doesNotMatch(said, /output$/m);
	};
	await runsNow("the first");
	await countsAgain();
	await runsNow("fresh", { fresh: true });
	await runsNow("one with more to it", { command: "cd repo && sh suite.sh | cat" });
	await runsNow("one with another word", { command: "cd repo && sh suite.sh more" });
	inRepo("a.ts", "two");
	await runsNow("a changed file");
	await countsAgain();
	inRepo("how", "exit 1");
	await runsNow("a failing one");
	await runsNow("again after a failure");
	// What no file shows, as a database: it is only told by the run.
	inRepo("how", `. ${join(gate, "outside")}`);
	writeFileSync(join(gate, "outside"), "true");
	await runsNow("one that depends on something outside");
	await countsAgain();
	writeFileSync(join(gate, "outside"), "exit 1");
	await runsNow("fresh, and failing", { fresh: true });
	await runsNow("again after the failure");
	writeFileSync(join(gate, "outside"), "true");
	await runsNow("one that passes");
	writeFileSync(join(gate, "outside"), "exit 1");
	execFileSync("git", ["init", "-q", join(repo, "inner")]);
	await runsNow("a failing one that can't be told apart");
	rmSync(join(repo, "inner"), { recursive: true });
	await runsNow("again after that failure");
	writeFileSync(join(gate, "outside"), "true");
	await runsNow("one that passes");
	writeFileSync(join(gate, "outside"), "exit 1");
	symlinkSync(repo, join(dir, "link"));
	await runsNow("a failing one by a link", { command: "cd link && sh suite.sh", fresh: true });
	await runsNow("again by the folder itself");
	inRepo("how", "echo x >> a.ts");
	assert.match(await runsNow("one that changes the code"), /won't count again: files changed while it ran/);
	await runsNow("again after that");
	inRepo("how", "sleep 60");
	await runsNow("one cut off", { timeout: 1 });
	await runsNow("again after that", { timeout: 1 });
	inRepo("how", "true");
	inRepo(REPO_FILE, "{}");
	await runsNow("one no longer named");
	await runsNow("again");
	assert.deepEqual(server.errors, []);
});

it("keeps a pass for a day, from a session's own worker only", async () => {
	const [key, task] = ["a".repeat(64), "b".repeat(64)];
	const passes = async (session: string) =>
		(await server.client({ kind: "worker", session } as unknown as PiRoamPrincipal, context)).get(
			Passed,
			{ session: h.session },
			context,
		);
	const own = await passes(h.session);
	const at = epochNow();
	await own.keep({ task, key, pass: { at, seconds: 5 } }, context);
	assert.deepEqual(await own.find({ task, key }, context), [{ at, seconds: 5 }]);
	await own.keep({ task, key, pass: { at: (at - COUNTS_MS) as typeof at, seconds: 5 } }, context);
	assert.deepEqual(await own.find({ task, key }, context), []);
	await assert.rejects(async () => (await passes("other")).find({ task, key }, context));
});
