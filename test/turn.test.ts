// The waits of a run go round only for a change or after a timer, also when what they read lags behind: a loop that never
// yields would freeze the session's worker.
import assert from "node:assert/strict";
import { it } from "node:test";
import {
	BACKGROUND_CONTEXT,
	type Context,
	type Ctx,
	constant,
	type PiRoamPrincipal,
	sleep,
	withCancel,
} from "@earendil-works/pi-roam/v1";
import { type HeldSeat, turnOf, whileRunning } from "../src/run.ts";

const ctx = BACKGROUND_CONTEXT as Ctx<PiRoamPrincipal>;

/** Runs `wait` until a timer ends it; `round` throws once it went round too often for one that yields. */
async function rounds(wait: (round: () => void, ctx: Ctx<PiRoamPrincipal>) => Promise<unknown>): Promise<number> {
	let count = 0;
	const { context, cancel } = withCancel(BACKGROUND_CONTEXT);
	const round = () => {
		if (++count > 100) throw new Error("It goes round without yielding");
	};
	const waiting = assert.rejects(wait(round, context as Ctx<PiRoamPrincipal>), (error: Error) => {
		assert.doesNotMatch(String(error), /without yielding/);
		return true;
	});
	await Promise.race([sleep(100, BACKGROUND_CONTEXT), waiting]);
	cancel();
	await waiting;
	return count;
}

it("says once that the command runs while the server's answer has not shown yet", async () => {
	const turn = constant({ ahead: 0, started: false, stopped: false });
	const count = await rounds((round, ctx) => {
		const start = async () => {
			round();
			return true;
		};
		return whileRunning({ turn, start } as unknown as HeldSeat, ctx);
	});
	assert.equal(count, 1);
});

it("waits for the next change of its place while the value read lags behind the one watched", async () => {
	const now = constant({ ahead: 1, started: false, stopped: false });
	const turn = {
		value: { ahead: 2, started: false, stopped: false },
		watch: (context: Context) => now.watch(context),
	};
	const count = await rounds((round, ctx) =>
		turnOf({ turn, start: async () => false } as unknown as HeldSeat, async () => round(), ctx),
	);
	assert.equal(count, 2);
});

it("gives up a command whose turn went to another", async () => {
	const turn = constant({ ahead: 1, started: false, stopped: false });
	assert.equal(await whileRunning({ turn, start: async () => false } as unknown as HeldSeat, ctx), "lost");
});

it("still sees a stop after a call that failed", async () => {
	const turns = [
		{ ahead: 0, started: false, stopped: false },
		{ ahead: 0, started: false, stopped: true },
	];
	const turn = { watch: (context: Context) => constant(turns.shift()!).watch(context) };
	const start = async () => {
		throw new Error("the link is down");
	};
	assert.equal(await whileRunning({ turn, start } as unknown as HeldSeat, ctx), "stopped");
});
