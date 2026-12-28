// Which press on an X counts: none that may have been meant for the X that stood there a moment before.
import assert from "node:assert/strict";
import { it } from "node:test";
import { presses } from "../src/presses.ts";

const at = (...rows: [string, number][]) => new Map(rows);

it("takes a press at once in a list that has not moved", () => {
	const guard = presses();
	guard.placed(at(["a", 0], ["b", 70]), 0);
	guard.placed(at(["a", 0], ["b", 70]), 900);
	assert.equal(guard.takes("b", 901), true);
});

it("takes no press on another X for 800 ms after one, but one on the same", () => {
	const guard = presses();
	guard.placed(at(["a", 0], ["b", 70]), 0);
	assert.equal(guard.takes("a", 1000), true);
	for (const now of [1001, 1120, 1400, 1799]) assert.equal(guard.takes("b", now), false);
	assert.equal(guard.takes("a", 1799), true);
	assert.equal(guard.takes("b", 2599), true);
});

it("takes no press for 800 ms on an X that moved or came, and at once on one that stayed", () => {
	const guard = presses();
	guard.placed(at(["run", 0], ["a", 70], ["b", 140]), 0);
	guard.placed(at(["run", 0], ["b", 70], ["c", 140]), 1000);
	for (const row of ["b", "c"]) assert.equal(guard.takes(row, 1799), false);
	assert.equal(guard.takes("run", 1001), true);
	assert.equal(guard.takes("run", 1801), true);
	assert.equal(guard.takes("c", 2601), true);
});

it("is not kept waiting longer than a second by a list that goes on moving", () => {
	const guard = presses();
	guard.placed(at(["a", 700]), 0);
	for (const step of [0, 300, 600, 900]) guard.placed(at(["a", 600 - step / 3]), 1000 + step);
	assert.equal(guard.takes("a", 1999), false);
	assert.equal(guard.takes("a", 2000), true);
});
