// `npm run link` on a machine without what it links: it says so instead of leaving links that lead nowhere.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, it } from "node:test";
import { fileURLToPath } from "node:url";

const dir = mkdtempSync(join(tmpdir(), "link-"));
after(() => rmSync(dir, { recursive: true, force: true }));

it("refuses to link a Pi Roam that is not installed", () => {
	copyFileSync(fileURLToPath(new URL("../link.mjs", import.meta.url)), join(dir, "link.mjs"));
	mkdirSync(join(dir, "bin"));
	writeFileSync(join(dir, "bin", "npm"), `#!/bin/sh\necho "${join(dir, "global")}"\n`);
	chmodSync(join(dir, "bin", "npm"), 0o755);
	const env = { ...process.env, PATH: `${join(dir, "bin")}${delimiter}${process.env.PATH}` };
	const ran = spawnSync(process.execPath, [join(dir, "link.mjs")], { env, encoding: "utf8" });
	assert.notEqual(ran.status, 0);
	assert.match(ran.stderr, /not installed/);
	assert.throws(() => lstatSync(join(dir, "node_modules/@earendil-works/pi-roam")), /ENOENT/);
});
