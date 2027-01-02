// Which bash commands count as a heavy one.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { it } from "node:test";
import { canBeHeavy, heavyIn } from "../src/shell.ts";
import { DEFAULTS, type Default } from "../src/suites.ts";
import { watched } from "../src/watched.ts";

const HEAVY = { commands: ["npm test", "cargo test", "npm run build"] };
const DEFAULT = { commands: [], off: [] };

it("finds a heavy command wherever bash would run it", () => {
	for (const text of [
		"npm test",
		"npm   test -- --watch=false",
		"cd /work/app && npm test",
		'cd "/a b" ; npm test 2>&1 | tail -20',
		"CI=1 FOO='a b' npm test",
		"env -u HOME CI=1 npm test",
		"timeout 600 npm test",
		"timeout -k 5 --preserve-status 10m npm test",
		"caffeinate -i -t 60 timeout 60 cargo test --all",
		"nice -n 10 npm run build",
		"time npm test",
		"/opt/homebrew/bin/npm test",
		"n'p'm \"test\"",
		"npm \\\n  test",
		"git status || npm test",
		"git status & npm test",
		"echo a\nnpm test",
		"(cd app && npm test)",
		"out=$(npm test 2>&1); echo $out",
		'echo "$(npm test)"',
		"echo `npm test`",
		"if npm test; then echo ok; fi",
		"for i in 1 2; do npm test; done",
		"! npm test",
		"{ npm test; }",
		"cat <<EOF > notes\nsomething\nEOF\nnpm test",
		"npm test > log 2>&1 &",
		"diff <(npm test) old",
		"timeout --signal KILL --kill-after 5 60 npm test",
		"env --unset FOO --chdir app npm test",
		"nice --adjustment 5 npm test",
		"time { npm test; }",
		"a=($(npm test))",
		"cat <<EOF\nIt's $(npm test)\nEOF",
		"[[ -n $CI ]] && npm test",
		watched("npm test"),
	])
		assert.ok(heavyIn(text, HEAVY), text);
	assert.equal(heavyIn("cd a && cargo test --release", HEAVY), "cargo test");
});

it("lets pass what only names one, another command, and what it can't read", () => {
	for (const text of [
		'rg "npm test"',
		"rg npm test",
		"git commit -m 'fix: npm test'",
		'git commit -m "run npm test && cargo test"',
		'echo "a; npm test"',
		"echo npm test",
		"echo a # npm test",
		"# npm test\nls",
		"cat <<'EOF' > README.md\nnpm test\nEOF",
		"cat <<-EOF\n\tnpm test\n\tEOF\nls",
		"cat <<< 'npm test'",
		"npm tests",
		"npm run tests",
		"npm install && npm run lint",
		"npm $what",
		"command -v npm test",
		"files=(npm test)",
		"for word in npm test; do echo $word; done",
		"[[ a == b ]]",
		"[[ $x =~ (a|npm test) ]]",
		"ls !(npm test)",
		"cat <<'EOF'\n$(npm test)\nEOF",
		"$(".repeat(20_000),
		"echo $((1 + 2)) $" + "{x:-npm test}",
		"ls > npm test",
		"./npm-test.sh",
		"bash -c 'npm test'",
		"npm test 'never closed",
		"case $a in x) npm test ;; esac",
		"",
	])
		assert.equal(heavyIn(text, HEAVY), undefined, text);
	assert.equal(heavyIn("npm test", { commands: [] }), undefined);
});

/** What the reader makes of each text, read in a process with little memory and time. */
function readAll(texts: readonly string[]) {
	const ran = spawnSync(
		process.execPath,
		["--max-old-space-size=128", "--disable-warning=ExperimentalWarning", join(import.meta.dirname, "reads.node.ts")],
		{ input: JSON.stringify(texts), encoding: "utf8", timeout: 20_000, killSignal: "SIGKILL", maxBuffer: 2 ** 28 },
	);
	const read = ran.stdout.split("\n").slice(0, -1);
	assert.equal(read.length, texts.length, `never ends: ${JSON.stringify(texts[read.length])}`);
	assert.equal(ran.status, 0, ran.stderr);
	return read.map((line) => JSON.parse(line) as { commands?: string[][]; folder?: string });
}

/** Every character that JavaScript counts as a space and bash as a part of a word. */
const ODD_SPACES = Array.from({ length: 0x10000 }, (_, code) => String.fromCharCode(code)).filter(
	(char) => /\s/.test(char) && !" \t\n".includes(char),
);

it("reads a space that bash knows as none as a part of the word", () => {
	assert.ok(["\r", "\f", "\v", "\u00a0", "\u2028", "\u3000", "\ufeff"].every((char) => ODD_SPACES.includes(char)));
	const read = readAll(
		ODD_SPACES.flatMap((char) => [
			`echo ok${char}\nnpm test`,
			`${char}npm test${char}`,
			`ls > ${char}a; ls 2>${char}`,
			`echo "$(ls ${char})" <<E${char}\n$(pwd${char})\nE${char}\nls`,
		]),
	).map(({ commands }) => commands);
	assert.deepEqual(
		read,
		ODD_SPACES.flatMap((char) => [
			[
				["echo", `ok${char}`],
				["npm", "test"],
			],
			[[`${char}npm`, `test${char}`]],
			[["ls"], ["ls"]],
			[["ls", char], ["echo", "\0"], [`pwd${char}`], ["ls"]],
		]),
	);
});

it("finds a pipe after any number of redirections at once", () => {
	const many = `cd a ${">&>".repeat(5_000)}`;
	assert.deepEqual(
		readAll([many, `${many} | ls`]).map(({ folder }) => folder),
		["a", undefined],
	);
});

it("comes to the end of any text", () => {
	const signs = "' \" $( ) ( ` } ${ <<E <<- E \\ && & | ; < > >& &> $ # $' $(( [[ ]] (( { ! a= 2 case time";
	const parts = ["npm test", "cd a", "\n", "\t", ...signs.split(" "), ...ODD_SPACES];
	let seed = 7;
	const next = () => {
		seed = (seed * 48271) % 2147483647;
		return seed;
	};
	readAll(
		Array.from({ length: 50_000 }, () =>
			Array.from({ length: next() % 16 }, () => parts[next() % parts.length]).join(next() % 2 ? "" : " "),
		),
	);
});

it("tells an entry that could match nothing", () => {
	for (const entry of HEAVY.commands) assert.equal(canBeHeavy(entry), true, entry);
	for (const entry of ["CI=1 npm test", "timeout 60 npm test", "cd app && npm test", '"npm test"', "npm test | tail"])
		assert.equal(canBeHeavy(entry), false, entry);
});

/** Per default: the runs it holds back, and those of a part, or of something else, that stay in bash. */
const RUNS: Readonly<Record<Default, readonly [whole: readonly string[], part: readonly string[]]>> = {
	vitest: [
		[
			"vitest",
			"npx vitest run",
			"pnpm vitest run --coverage",
			"pnpm exec vitest --no-coverage",
			"yarn vitest --run",
			"yarn run vitest run",
		],
		[
			"npx vitest run src/a.test.ts",
			"pnpm vitest --changed",
			"vitest run -t name",
			"vitest run --project web",
			"vitest related a.ts",
			"vitest run --config unit.config.ts",
			"vitest watch",
			"vitest --watch",
			"vitest run $FILES",
			"npx -p other vitest",
			"pnpm --filter web exec vitest run",
		],
	],
	playwright: [
		[
			"npx playwright test",
			"pnpm exec playwright test --workers=2",
			"playwright test -j 4 --reporter list",
			"yarn run playwright test --update-snapshots",
		],
		[
			"npx playwright test e2e/a.spec.ts",
			"npx playwright test -g name",
			"npx playwright test --project=web",
			"npx playwright test --last-failed",
			"npx playwright test --ui",
			"npx playwright test -c smoke.config.ts",
			"npx playwright install",
		],
	],
	jest: [
		["jest", "npx jest --ci -w 2", "node_modules/.bin/jest --runInBand"],
		[
			"jest a.test.js",
			"jest -c unit.config.js",
			"npx jest -t name",
			"jest --onlyChanged",
			"jest --watch",
			"jest --findRelatedTests a.js",
		],
	],
	"package-test": [
		[
			"npm test",
			"npm run -s test",
			"pnpm test",
			"pnpm -r test",
			"yarn test --coverage",
			"npm t -- --watch=false",
			"npm test --workspaces --if-present",
			"npm run test -ws",
			"npm test --prefix web",
			"npm test -s",
			"pnpm test -- run",
			"pnpm -r --parallel --workspace-concurrency 2 test",
		],
		[
			"npm test -- one.test.ts",
			"npm test one.test.ts",
			"npm test -- --grep name",
			"pnpm --filter web test",
			"npm test -w web",
			"npm -w web test",
			"npm run test:unit",
			"yarn workspace web test",
			"pnpm install",
		],
	],
	"cargo-test": [
		["cargo test", "cargo +nightly t --workspace", "cargo test --release -j4 -- --nocapture"],
		["cargo test -p a", "cargo test name", "cargo test --test api", "cargo test -- name", "cargo test --lib"],
	],
	"cargo-build": [
		["cargo build", "cargo b --release"],
		["cargo build -p a", "cargo check", "cargo build --bin a"],
	],
	"cargo-clippy": [
		["cargo clippy --all-targets -- -D warnings", "cargo clippy -- -Dwarnings"],
		["cargo clippy -p a", "cargo fmt"],
	],
	"go-test": [
		["go test ./...", "go test -race -count=1 ./...", "go test ./... -timeout 5m"],
		["go test ./internal/...", "go test", "go test -run Name ./...", "go test -short ./...", "go vet ./..."],
	],
};

it("knows a whole run of each default from a part of one", () => {
	for (const id of DEFAULTS) {
		const [whole, part] = RUNS[id];
		for (const text of whole) {
			assert.ok(heavyIn(text, DEFAULT), text);
			assert.equal(heavyIn(text, { commands: [], off: [id] }), undefined, `${text}, turned off`);
		}
		for (const text of part) assert.equal(heavyIn(text, DEFAULT), undefined, text);
	}
});

it("lets a part of a command that a person named pass, and holds back all of another's", () => {
	const named = { commands: ["npm test", "pnpm verify", "cargo test -p big", "sh ci.sh"], off: [...DEFAULTS] };
	for (const text of ["npm run test", "pnpm run verify", "cargo test -p big --release", "sh ci.sh HEAD"])
		assert.ok(heavyIn(text, named), text);
	for (const text of ["npm test -- a.test.ts", "pnpm verify src/a.ts", "cargo test -p big name", "cargo test"])
		assert.equal(heavyIn(text, named), undefined, text);
});
