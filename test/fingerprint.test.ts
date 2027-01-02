// When a command's pass counts again: only while nothing it may depend on changed.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { NodeExecutionEnv } from "@earendil-works/pi-roam/v1/worker";
import { fingerprint, same } from "../src/fingerprint.ts";

/** Its name holds what a pattern would read as its own. */
const root = join(realpathSync(mkdtempSync(join(tmpdir(), "lane-print-"))), "a[x] {b,c}");
const repo = join(root, "repo");
const at = (path: string) => join(repo, path);
/** Without the settings of whoever runs the tests: their hooks would judge these commits. */
const PLAIN = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
const git = (...args: string[]) =>
	execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@b", ...args], {
		cwd: repo,
		stdio: "pipe",
		env: { ...process.env, ...PLAIN },
	});

before(() => {
	for (const folder of ["repo/src", "repo/node_modules/dep", "repo/coverage", "outside"])
		mkdirSync(join(root, folder), { recursive: true });
	git("init", "-q");
	writeFileSync(at(".gitignore"), "node_modules/\ncoverage/\n.env\n");
	writeFileSync(at("src/a.ts"), "one");
	writeFileSync(at("untracked.ts"), "one");
	writeFileSync(at(".env"), "SECRET=hunter2");
	writeFileSync(at("node_modules/dep/index.js"), "one");
	writeFileSync(join(root, "outside/lib.js"), "one");
	symlinkSync(join(root, "outside"), at("node_modules/linked"));
	git("add", ".gitignore", "src");
	git("commit", "-qm", "a");
});
after(() => rmSync(root, { recursive: true, force: true }));

const print = (shellEnv: NodeJS.ProcessEnv = process.env, seed = "npm test", folder = ".") =>
	fingerprint(new NodeExecutionEnv({ cwd: repo, shellEnv }), folder, seed, ["coverage"], context);
async function key(...args: Parameters<typeof print>) {
	const said = await print(...args);
	assert.ok("key" in said, JSON.stringify(said));
	return said.key;
}

it("stays while nothing changes but the folders of output", async () => {
	const first = await print();
	writeFileSync(at("coverage/report.txt"), String(Math.random()));
	assert.ok(same(first, await print()));
});

it("is another one after each change that may matter", async () => {
	const seen = new Set([await key()]);
	const changed = async (what: string, act: () => void) => {
		act();
		const now = await key();
		assert.ok(!seen.has(now), what);
		seen.add(now);
	};
	await changed("a tracked file", () => writeFileSync(at("src/a.ts"), "two"));
	await changed("its mode", () => chmodSync(at("src/a.ts"), 0o755));
	await changed("the index", () => git("add", "src/a.ts"));
	await changed("the commit", () => git("commit", "-qm", "b"));
	await changed("the branch", () => git("switch", "-qc", "other"));
	await changed("an untracked file", () => writeFileSync(at("untracked.ts"), "two"));
	await changed("a new file", () => writeFileSync(at("new.ts"), ""));
	await changed("a file gone", () => rmSync(at("new.ts")) ?? rmSync(at("untracked.ts")));
	await changed("an ignored secret", () => writeFileSync(at(".env"), "SECRET=hunter3"));
	await changed("an installed package", () => writeFileSync(at("node_modules/dep/index.js"), "two"));
	await changed("what a link outside leads to", () => writeFileSync(join(root, "outside/lib.js"), "two"));
	await changed("a package that a folder above brings", () => {
		mkdirSync(join(root, "node_modules/up"), { recursive: true });
		writeFileSync(join(root, "node_modules/up/index.js"), "one");
	});
	await changed("its content", () => writeFileSync(join(root, "node_modules/up/index.js"), "two"));
	await changed("settings above", () => writeFileSync(join(root, "package.json"), "{}"));
	await changed("a tag", () => git("tag", "v1"));
	await changed("a file hidden from git status", () => {
		git("update-index", "--assume-unchanged", "src/a.ts");
		writeFileSync(at("src/a.ts"), "three");
	});
	git("update-index", "--no-assume-unchanged", "src/a.ts");
	await changed("a tracked file in a folder of output", () => {
		writeFileSync(at("coverage/kept.txt"), "one");
		git("add", "-f", "coverage/kept.txt");
	});
	await changed("its content", () => writeFileSync(at("coverage/kept.txt"), "two"));
	const here = await key();
	assert.notEqual(await key({ ...process.env, MODE: "x" }), here, "a variable");
	assert.notEqual(await key(process.env, "npm run other"), here, "the command or the machine");
	assert.notEqual(await key(process.env, "npm test", "src"), here, "the folder");
	const bin = join(root, "bin");
	mkdirSync(bin);
	const PATH = `${bin}:${process.env.PATH}`;
	const without = await key({ ...process.env, PATH });
	writeFileSync(join(bin, "node"), "#!/bin/sh\necho other\n", { mode: 0o755 });
	assert.notEqual(await key({ ...process.env, PATH }), without, "a program");
});

it("stays when output changes beside a tracked file in its folder", async () => {
	writeFileSync(at("coverage/.gitkeep"), "");
	git("add", "-f", "coverage/.gitkeep");
	const first = await print();
	writeFileSync(at("coverage/report.txt"), String(Math.random()));
	mkdirSync(at("coverage/html"));
	writeFileSync(at("coverage/html/index.html"), "one");
	assert.ok(same(first, await print()));
	writeFileSync(at("coverage/.gitkeep"), "two");
	assert.notEqual(await key(), "key" in first && first.key, "the tracked file");
});

it("tells a change that was put back while the command ran", async () => {
	const first = await print();
	const text = readFileSync(at("src/a.ts"));
	writeFileSync(at("src/a.ts"), "between");
	writeFileSync(at("src/a.ts"), text);
	utimesSync(at("src/a.ts"), 1, 1);
	const later = await print();
	assert.ok("key" in first && "key" in later);
	assert.equal(later.key, first.key);
	assert.equal(same(first, later), false);
});

it("gives none, and says why, where it can't see everything", async () => {
	const why = async () => {
		const said = await print();
		return "why" in said ? said.why : "";
	};
	mkdirSync(at("inner"));
	execFileSync("git", ["init", "-q", at("inner")]);
	assert.match(await why(), /another repository is inside/);
	rmSync(at("inner"), { recursive: true });
	chmodSync(at("node_modules/dep"), 0);
	assert.match(await why(), /can't be read/);
	chmodSync(at("node_modules/dep"), 0o755);
	const bare = new NodeExecutionEnv({ cwd: join(root, "outside") });
	assert.ok("why" in (await fingerprint(bare, ".", "npm test", [], context)), "no repository");
});
