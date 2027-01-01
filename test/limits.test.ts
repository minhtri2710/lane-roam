// How many workers a command in the lane gets, and that a number already set stays.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { NodeExecutionEnv } from "@earendil-works/pi-roam/v1/worker";
import { limitsOf, workersOf } from "../src/limits.ts";

const dir = realpathSync(mkdtempSync(join(tmpdir(), "lane-limits-")));
after(() => rmSync(dir, { recursive: true, force: true }));
const NAMES = ["LANE_WORKERS", "VITEST_MAX_WORKERS", "CARGO_BUILD_JOBS", "RUST_TEST_THREADS", "GOFLAGS"];

let made = 0;
/** What the shell of a command has in a new repository with `files`; its own environment sets `own`. */
async function given(files: Record<string, string>, { command = "npm test", own = {}, folder = "." } = {}) {
	const at = join(dir, String(made++));
	mkdirSync(at);
	execFileSync("git", ["init", "-q", at]);
	for (const [name, text] of Object.entries(files)) {
		mkdirSync(dirname(join(at, name)), { recursive: true });
		writeFileSync(join(at, name), text);
	}
	const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !NAMES.includes(name)));
	const shellEnv = { ...clean, CARGO_HOME: join(at, "home"), GOENV: "off", ...own };
	const env = new NodeExecutionEnv({ cwd: at, shellEnv });
	const line = await limitsOf(env, command, folder, context);
	let said = "";
	const onOutput = (text: string) => {
		said += text;
	};
	await env.exec(`${line}${NAMES.map((name) => `echo "${name}=$${name}"`).join("\n")}`, { onOutput }, context);
	const all = said.trim().split("\n");
	return Object.fromEntries(all.map((each) => each.split(/=(.*)/s)).filter(([, value]) => value !== ""));
}

it("gives half the cores, and no more than half the memory holds at 2 GB each", () => {
	const gb = (count: number) => count * 1024 * 1024;
	assert.equal(workersOf(8, gb(24)), 4);
	assert.equal(workersOf(16, gb(16)), 4);
	assert.equal(workersOf(10, gb(15.6)), 4, "what Linux counts of 16 GB");
	assert.equal(workersOf(1, gb(1)), 1);
});

it("gives each tool of a repository its number", async () => {
	const vitest = await given({ "package.json": '{ "scripts": { "test": "vitest run" } }' });
	const workers = vitest.LANE_WORKERS!;
	assert.match(workers, /^[1-9]\d*$/);
	assert.deepEqual(vitest, { LANE_WORKERS: workers, VITEST_MAX_WORKERS: workers });
	assert.deepEqual(await given({ "Cargo.toml": "" }), {
		LANE_WORKERS: workers,
		CARGO_BUILD_JOBS: workers,
		RUST_TEST_THREADS: workers,
	});
	assert.deepEqual(await given({ "a.txt": "" }), { LANE_WORKERS: workers });
});

it("leaves a number that the person, the command or the repository set", async () => {
	const js = { "package.json": "{}" };
	const own = { LANE_WORKERS: "3", VITEST_MAX_WORKERS: "2" };
	assert.deepEqual(await given(js, { own }), own);
	assert.deepEqual(await given(js, { own: { LANE_WORKERS: "3" } }), { LANE_WORKERS: "3", VITEST_MAX_WORKERS: "3" });
	const none = async (files: Record<string, string>, how = {}) =>
		assert.deepEqual(Object.keys(await given(files, how)), ["LANE_WORKERS"], JSON.stringify([files, how]));
	await none(js, { command: "npx vitest run --maxWorkers=2" });
	await none(js, { command: "npx vitest run --no-file-parallelism" });
	await none({ "package.json": '{ "scripts": { "test": "vitest run --max-workers 1" } }' });
	await none({ ...js, "tests/vitest.db.config.ts": "export default { test: { fileParallelism: false } };" });
	await none({ ...js, ".gitignore": ".env", ".env": "VITEST_MAX_WORKERS=1" });
	await none({ ...js, ".gitignore": "config/", 'config/a "é"/.env': "VITEST_MAX_WORKERS=1" });
	await none({ "Cargo.toml": "", Makefile: "export RUST_TEST_THREADS ?= 1" });
	await none({ "Cargo.toml": "", ".cargo/config.toml": "[build]\njobs = 1" });
	await none({ "Cargo.toml": "", ".cargo/config.toml": '[env]\nRUST_TEST_THREADS = "1"' });
	await none({ "Cargo.toml": "", "home/config.toml": "[build]\njobs = 1" });
	await none({ "a/Cargo.toml": "", ".cargo/config.toml": "[build]\njobs = 1" }, { folder: "a" });
});

it("gives Go its number only without flags of its own", { skip: !hasGo() && "no Go here" }, async () => {
	const { LANE_WORKERS, GOFLAGS } = await given({ "go.mod": "module a" });
	assert.equal(GOFLAGS, `-p=${LANE_WORKERS}`);
	assert.equal((await given({ "go.mod": "module a", Makefile: "GOFLAGS ?= -tags=integration" })).GOFLAGS, undefined);
	assert.equal((await given({ "go.mod": "module a" }, { own: { GOFLAGS: "-mod=mod" } })).GOFLAGS, "-mod=mod");
});

function hasGo() {
	try {
		execFileSync("go", ["version"]);
		return true;
	} catch {
		return false;
	}
}
