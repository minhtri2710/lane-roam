// Which commands passed and on what, by a digest that says nothing else (`fingerprint.ts`). Only that, never an output, and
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
import { Kept, Pass, Passed, PassKey } from "../contract.ts";
import { lanePlugin } from "../plugin.ts";

/** A pass counts no longer than this: what no digest shows, as the day, changes too. */
export const COUNTS_MS = 24 * 60 * 60 * 1000;
const MOST = 200;

const Passes = lanePlugin.document("passes", {
	version: 1,
	schema: obj({ passes: map(Pass) }),
	initial: () => ({ passes: {} }),
});
const Store = lanePlugin.local("passes-kept", {
	version: 1,
	params: {},
	members: {
		find: method(obj({ key: PassKey }), Kept),
		keep: method(obj({ key: PassKey, pass: Pass })),
		drop: method(obj({ key: PassKey })),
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
			find: async ({ key }) => {
				const pass = document.value.passes[key];
				return pass !== undefined && counts(pass) ? [pass] : [];
			},
			keep: ({ key, pass }, ctx) =>
				self.tx(async (tx) => {
					const { passes } = await tx.draft(document);
					passes[key] = pass;
					const old = Object.entries(passes).sort(([, one], [, other]) => other.at - one.at);
					for (const [at, [each, { at: when }]] of old.entries())
						if (at >= MOST || !counts({ at: when })) delete passes[each];
					return null;
				}, ctx),
			drop: ({ key }, ctx) =>
				self.tx(async (tx) => {
					delete (await tx.draft(document)).passes[key];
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
