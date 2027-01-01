// Which bash commands count as a heavy one.
import assert from "node:assert/strict";
import { it } from "node:test";
import { canBeHeavy, commandsOf, heavyIn } from "../src/shell.ts";
import { watched } from "../src/watched.ts";

const HEAVY = ["npm test", "cargo test", "npm run build"];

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
	assert.equal(heavyIn("cd a && cargo test -p b", HEAVY), "cargo test");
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
		"npm run test",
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
	assert.equal(heavyIn("npm test", []), undefined);
});

it("reads any text without failing", () => {
	const parts = [
		"npm test",
		"'",
		'"',
		"$(",
		")",
		"(",
		"`",
		"${",
		"}",
		"<<E",
		"\n",
		"\\",
		"&&",
		"|",
		">",
		"$",
		"#",
		"$'",
	];
	let seed = 7;
	const next = () => {
		seed = (seed * 48271) % 2147483647;
		return seed;
	};
	for (let round = 0; round < 20_000; round++) {
		const text = Array.from({ length: next() % 9 }, () => parts[next() % parts.length]).join(next() % 2 ? "" : " ");
		commandsOf(text);
	}
});

it("tells an entry that could match nothing", () => {
	for (const entry of HEAVY) assert.equal(canBeHeavy(entry), true, entry);
	for (const entry of ["CI=1 npm test", "timeout 60 npm test", "cd app && npm test", '"npm test"', "npm test | tail"])
		assert.equal(canBeHeavy(entry), false, entry);
});
