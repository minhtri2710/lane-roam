// Of each command, by a digest of it, its folder and machine, the last run if it passed, and on what, by a digest that says
// nothing else (`fingerprint.ts`). Only that, never an output, and
// in the memory of the server only: a start of Pi forgets them.
import {
	type Admit,
	allow,
	constant,
	deny,
	epochNow,
	type FacetHost,
	map,
	method,
	obj,
	type PiRoamPrincipal,
} from "@earendil-works/pi-roam/v1";
import { Kept, Pass, Passed, PassKey, PassOf } from "../contract.ts";
import { lanePlugin } from "../plugin.ts";

/** A pass counts no longer than this: what no digest shows, as the day, changes too. */
export const COUNTS_MS = 24 * 60 * 60 * 1000;
const MOST = 200;

const Passes = lanePlugin.document("passes", {
	version: 1,
	schema: obj({ passes: map(obj({ key: PassKey, pass: Pass })) }),
	initial: () => ({ passes: {} }),
});
const Store = lanePlugin.local("passes-kept", {
	version: 1,
	params: {},
	members: {
		find: method(PassOf, Kept),
		keep: method(obj({ task: PassKey, key: PassKey, pass: Pass })),
		drop: method(obj({ task: PassKey })),
	},
});

const ownWorker: Admit<typeof Passed, PiRoamPrincipal> = ({ session }, principal) =>
	constant(
		principal.kind === "worker" && principal.session === session
			? allow({})
			: deny("lane: a session's own worker only"),
	);

export function servePassed(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(Store, (_params, self) => {
		const document = self.document(Passes);
		const counts = ({ at }: { readonly at: number }) => epochNow() - at < COUNTS_MS;
		return {
			find: async ({ task, key }) => {
				const last = document.value.passes[task];
				return last !== undefined && last.key === key && counts(last.pass) ? [last.pass] : [];
			},
			keep: ({ task, key, pass }, ctx) =>
				self.tx(async (tx) => {
					const { passes } = await tx.draft(document);
					passes[task] = { key, pass };
					const old = Object.entries(passes).sort(([, one], [, other]) => other.pass.at - one.pass.at);
					for (const [at, [each, last]] of old.entries())
						if (at >= MOST || !counts(last.pass)) delete passes[each];
					return null;
				}, ctx),
			drop: ({ task }, ctx) =>
				self.tx(async (tx) => {
					delete (await tx.draft(document)).passes[task];
					return null;
				}, ctx),
		};
	});
	host.serve(
		Passed,
		(_params, _principal, _admitted, self) => {
			const store = self.get(Store, {});
			return {
				find: (args, ctx) => store.find(args, ctx),
				keep: (args, ctx) => store.keep(args, ctx),
				drop: (args, ctx) => store.drop(args, ctx),
			};
		},
		{ admit: ownWorker },
	);
}
