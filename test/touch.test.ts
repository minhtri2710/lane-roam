// Real presses on X in the whole app at 380 px: a finger that stays for a moment, which makes a button larger, double
// presses, and presses on an X that just moved.
import assert from "node:assert/strict";
import {
	cpSync,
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
import { after, before, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	BACKGROUND_CONTEXT as context,
	type FolderPath,
	type Reference,
	sessionOf,
	until,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import type { ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { makeThing, makeWorkspace, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { BROWSER_SKIP, ids, openPage, owner, TEST_MODEL_PROVIDER } from "@earendil-works/pi-roam/v1/testing";
import { Seat } from "../contract.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const nap = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let dir: string;
let slow: string;
before(() => {
	dir = realpathSync(mkdtempSync(join(tmpdir(), "lane-touch-")));
	// The test model provider, but it writes its answers at a model's pace.
	slow = join(dir, "slow");
	cpSync(TEST_MODEL_PROVIDER, slow, { recursive: true });
	symlinkSync(join(ROOT, "node_modules"), join(slow, "node_modules"));
	const change = (name: string, from: string, to: string) => {
		const file = join(slow, name);
		const code = readFileSync(file, "utf8");
		assert.ok(code.includes(from), `${name}: ${from}`);
		writeFileSync(file, code.replace(from, to));
	};
	change("contract.ts", '"pi.test-model-provider"', '"test.slow-provider"');
	change("plugin.json", '"pi.test-model-provider",', '"test.slow-provider", "version": "0.0.1",');
	change("worker.ts", "provider: FAUX_PROVIDER }", "provider: FAUX_PROVIDER, tokensPerSecond: 60 }");
});
after(() => rmSync(dir, { recursive: true, force: true }));

/** The rail of a session at 380 px, touched or with a mouse. */
async function rail(phone: boolean) {
	const page = await openPage(
		{ plugins: [ROOT, slow], as: owner, viewport: { width: 380, height: 844, phone } },
		context,
	);
	const { browser, server } = page;
	const by = { kind: "person", person: page.as.person } as const;
	const folder = join(server.home, "shop") as FolderPath;
	mkdirSync(folder, { recursive: true });
	const pi = await server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
	const { FauxModelProvider } = await import(join(slow, "contract.ts"));
	const { machine, project, session } = await server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const { thing } = await ctx.get(OneThing, { kind: ThisDevice.name });
		const machine = (await until(thing, (id) => id !== "", ctx)) as MachineId;
		const shop = { workspace: pi, name: "Shop", input: { machine, folder }, by };
		const { workspace: project } = await makeWorkspace(things, Project, shop, ctx);
		const script = ["word ".repeat(1900)];
		const { thing: provider } = await makeThing(
			things,
			FauxModelProvider,
			{ workspace: pi, name: "Slow", input: { script }, by },
			ctx,
		);
		const input = {
			model: { provider: provider as ProviderId, model: ids.model("faux-1"), thinking: "off" },
		} as const;
		const made = await makeWorkspace(things, SessionWorkspace, { workspace: project, name: "Cart", input, by }, ctx);
		return { machine, project, session: sessionOf(made.workspace)! };
	}, context);
	const worker = await server.client({ kind: "worker", session } as never, context);
	const held = new Map<string, Reference<typeof Seat>>();
	const stopped: string[] = [];
	const end = (seat: string) => {
		held.get(seat)?.release();
		held.delete(seat);
	};
	let round = 0;
	/** A new line at rest, one that runs and three that wait; their seats. */
	const fresh = async () => {
		for (const seat of [...held.keys()]) end(seat);
		await browser.wait('document.querySelector("[data-lane]") === null');
		stopped.length = 0;
		round++;
		const seats = ["run", "a", "b", "c"].map((name) => name + round);
		for (const seat of seats) {
			const one = await worker.get(Seat, { session, machine, seat, command: seat }, context);
			held.set(seat, one);
			void until(one.turn, (now) => now.stopped, context).then(
				() => {
					stopped.push(seat);
					end(seat);
				},
				() => {},
			);
		}
		await held.get(seats[0]!)!.start({}, context);
		const fold =
			'[...document.querySelectorAll("[data-lane] button")].find((one) => /3 waiting/.test(one.textContent))';
		await browser.wait(fold);
		await browser.evaluate(`${fold}.click()`);
		await browser.wait('document.querySelectorAll("[data-lane-stop]").length === 4');
		await nap(1300);
		return seats;
	};
	const middle = (seat: string) =>
		browser.evaluate<{ x: number; y: number }>(
			`(() => { const r = document.querySelector("[data-lane-seat=${seat}] [data-lane-stop]").getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
		);
	const press = async ({ x, y }: { x: number; y: number }, stays: number) => {
		const mouse = (type: string, buttons: number) =>
			browser.call("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons, clickCount: 1 });
		if (phone) await browser.call("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
		else await mouse("mousePressed", 1);
		await nap(stays);
		if (phone) await browser.call("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
		else await mouse("mouseReleased", 0);
	};
	const say = () =>
		server.host.root(async (ctx) => {
			const author = { kind: "plugin", plugin: ids.plugin("beowulf.lane"), name: "Test" } as const;
			await (await ctx.get(SessionControl, { session })).send(
				{ text: "Go.", author, requestId: "go", whenBusy: "steer" },
				ctx,
			);
		}, context);
	const words = () => browser.evaluate<number>('document.body.textContent.split("word").length');
	await page.open(`/w/${pi}/${project}/${session}`);
	const menu = '[...document.querySelectorAll("button")].find((one) => one.ariaLabel === "Projects and sessions")';
	await browser.wait(menu);
	await nap(1000);
	await browser.evaluate(`${menu}.click()`);
	await nap(900);
	return { page, browser, fresh, middle, press, say, words, end, stopped };
}

for (const written of [false, true])
	it(
		`stops one command at the first tap, however long the finger stays${written ? ", while an answer is written" : ""}`,
		{ skip: BROWSER_SKIP, timeout: 120_000 },
		async () => {
			const at = await rail(true);
			try {
				if (written) await at.say();
				const missed: string[] = [];
				for (const stays of [50, 100, 200])
					for (const row of [0, 1, 3]) {
						const seat = (await at.fresh())[row]!;
						const words = await at.words();
						await at.press(await at.middle(seat), stays);
						await nap(700);
						if (written) assert.ok((await at.words()) > words, "the answer is being written");
						if (at.stopped.join() !== seat) missed.push(`${stays} ms on ${seat}: ${at.stopped.join()}`);
					}
				assert.deepEqual(missed, []);
			} finally {
				await at.page.close(context);
			}
		},
	);

for (const phone of [false, true])
	it(
		`stops one command by a double press of ${phone ? "a finger" : "the mouse"}`,
		{ skip: BROWSER_SKIP, timeout: 120_000 },
		async () => {
			const at = await rail(phone);
			try {
				const wrong: string[] = [];
				for (const pause of [120, 250, 400])
					for (const stays of [0, 50]) {
						const seat = (await at.fresh())[1]!;
						const place = await at.middle(seat);
						await at.press(place, stays);
						await nap(pause - stays);
						await at.press(place, stays);
						await nap(1000);
						if (at.stopped.join() !== seat) wrong.push(`${pause}/${stays} ms: ${at.stopped.join()}`);
					}
				assert.deepEqual(wrong, []);
			} finally {
				await at.page.close(context);
			}
		},
	);

it(
	"takes no tap on an X that just moved, and the first after the pause, however often it was tapped",
	{ skip: BROWSER_SKIP, timeout: 120_000 },
	async () => {
		const at = await rail(true);
		try {
			for (const taps of [[0], [300], [650], [900], [100, 350, 600, 900]]) {
				const [run, , seat] = await at.fresh();
				const before = await at.middle(seat!);
				at.end(run!);
				await at.browser.wait('document.querySelectorAll("[data-lane-stop]").length === 3');
				const start = performance.now();
				const place = await at.middle(seat!);
				assert.ok(place.y < before.y - 20, "it moved");
				for (const then of taps) {
					await nap(Math.max(0, start + then - performance.now()));
					await at.press(place, 50);
					if (then < 800) {
						await nap(60);
						assert.deepEqual(at.stopped, [], `${then} ms of ${taps.join()}`);
					}
				}
				await nap(700);
				assert.deepEqual(at.stopped, taps.at(-1)! > 800 ? [seat] : [], taps.join());
			}
		} finally {
			await at.page.close(context);
		}
	},
);
