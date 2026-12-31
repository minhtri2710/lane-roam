// What a repository's own file adds to the heavy commands.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { NodeExecutionEnv } from "@earendil-works/pi-roam/v1/worker";
import { REPO_FILE, repoAt, repoOf } from "../src/repo.ts";
import { folderOf } from "../src/shell.ts";

const dir = realpathSync(mkdtempSync(join(tmpdir(), "lane-repo-")));
after(() => rmSync(dir, { recursive: true, force: true }));

it("takes the full run and the heavy commands, and says why it takes nothing", () => {
	assert.deepEqual(repoOf('{ "quick": "npx vitest --changed", "full": "pnpm verify", "heavy": ["pnpm e2e"] }'), {
		commands: ["pnpm verify", "pnpm e2e"],
		reuse: [],
		writes: [],
		quick: "npx vitest --changed",
	});
	for (const [text, why] of [
		["{", /no JSON/],
		["[]", /is not used/],
		['{ "heavy": "pnpm e2e" }', /heavy/],
		['{ "off": ["vitest"] }', /is not used/],
		['{ "heavy": ["cd app && pnpm e2e"] }', /would match nothing/],
		...[
			"npm run build",
			"pnpm ci:local",
			"sh gate.sh",
			"pnpm migrate",
			"make deploy",
			"npx vitest run -u",
			"npm run rebuildAll",
			"npm run dbMigrate",
			"npm run db:migration",
		].map((each) => [JSON.stringify({ reuse: [each] }), /run for what it does/] as const),
		...["/tmp/out", "../out", ".", "node_modules", ".env", "app/.env.local", "web/node_modules"].map(
			(each) => [JSON.stringify({ writes: [each] }), /only a folder of output/] as const,
		),
	] as const) {
		const { commands, problem } = repoOf(text);
		assert.deepEqual(commands, []);
		assert.match(problem ?? "", why, text);
	}
});

it("keeps the heavy commands of a file whose reuse is wrong", () => {
	const { commands, reuse, problem } = repoOf(
		'{ "heavy": ["pnpm e2e"], "reuse": ["npm run test:unit", "npm run build"] }',
	);
	assert.deepEqual([commands, reuse], [["pnpm e2e"], []]);
	assert.match(problem ?? "", /nothing is reused/);
	assert.equal(repoOf('{ "reuse": ["npm run test:builder", "npx vitest run src/migrations"] }').problem, undefined);
});

it("reads the nearest file up to the repository's root, and none above it", async () => {
	const env = new NodeExecutionEnv({ cwd: dir });
	const say = (folder: string, command: string) => {
		mkdirSync(join(dir, folder, ".pi"), { recursive: true });
		writeFileSync(join(dir, folder, REPO_FILE), JSON.stringify({ heavy: [command] }));
	};
	say(".", "above");
	mkdirSync(join(dir, "app/.git"), { recursive: true });
	mkdirSync(join(dir, "app/web/src"), { recursive: true });
	const heavy = async (folder: string) => (await repoAt(env, folder, context)).commands;
	assert.deepEqual(await heavy("app/web/src"), []);
	say("app", "root");
	assert.deepEqual(await heavy("app/web/src"), ["root"]);
	say("app/web", "near");
	assert.deepEqual(await heavy(join(dir, "app/web/src")), ["near"]);
	assert.deepEqual(await heavy("gone"), []);
});

it("knows the folder of a command only where all of it runs there", () => {
	assert.equal(folderOf("npm test | tail"), ".");
	assert.equal(folderOf("cd '/a b' && CI=1 npm test; echo $?"), "/a b");
	assert.equal(folderOf("cd a; npm test 2>&1 | tail"), "a");
	for (const text of [
		"cd a && npm test; cd b && npm test",
		"npm test && cd a",
		"cd $DIR && npm test",
		"cd - && npm test",
		"(cd a && npm run build) && npm test",
		"x=$(cd a && pwd); npm test",
		"cd a | cat; npm test",
		"cd a 2>&1 | cat; npm test",
		"eval 'cd a && npm test'",
		"bash -ce 'cd a && npm test'",
		"cd a && true & npm test",
		"env -C a npm test",
		"make -C a test",
		"bash -c 'cd a && npm test'",
		"npm --prefix a test",
		"pnpm -C a test",
		"case a in b) ;; esac",
	])
		assert.equal(folderOf(text), undefined, text);
});
