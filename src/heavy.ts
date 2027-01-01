// The projects' heavy commands on the server: kept for good, set by people who may edit the project, read by the workers.
import {
	type Admit,
	allow,
	arr,
	bool,
	constant,
	deny,
	type FacetHost,
	invalid,
	map,
	method,
	obj,
	type PiRoamPrincipal,
	type Reference,
	SessionId,
	type Static,
	str,
	Workspace,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { callerOfPrincipal, givesTo, WorkspaceKindOf } from "@earendil-works/pi-roam/v1/server";
import { Commands, DefaultId, HeavyCommands, HeavyHere, Here } from "../contract.ts";
import { lanePlugin } from "../plugin.ts";
import { canBeHeavy } from "./shell.ts";
import { DEFAULTS } from "./suites.ts";

const Projects = obj({ projects: map(Commands) });
const Kept = lanePlugin.document("heavy", {
	version: 1,
	schema: Projects,
	initial: () => ({ projects: {} }),
	persist: true,
	// Small, and rarely changed.
	checkpointWhen: () => true,
});

/** The defaults turned off, by project. Ids as plain text: one that a later version doesn't know is left out when read. */
const Off = obj({ projects: map(arr(str())) });
const KeptOff = lanePlugin.document("defaults-off", {
	version: 1,
	schema: Off,
	initial: () => ({ projects: {} }),
	persist: true,
	checkpointWhen: () => true,
});
const offIn = ({ projects }: Static<typeof Off>, project: string) =>
	DEFAULTS.filter((id) => projects[project]?.includes(id));

const Heavy = lanePlugin.local("heavy", {
	version: 2,
	params: {},
	members: {
		kept: Projects,
		off: Off,
		set: method(obj({ project: WorkspaceId, commands: Commands })),
		turn: method(obj({ project: WorkspaceId, id: DefaultId, on: bool() })),
		of: method(obj({ session: SessionId }), Here),
	},
});

/** Those present in a project read its commands; who may rename it, an Editor, sets them. People only. */
const byProject: Admit<typeof HeavyCommands, PiRoamPrincipal> = ({ project }, principal, self) => {
	if (principal.kind !== "person") return constant(deny("lane: people only"));
	const { kind } = self.get(WorkspaceKindOf, { workspace: project });
	return self.derive([kind, givesTo(self, project, callerOfPrincipal(principal))], ([is, given]) => {
		if (is !== Project.name || !Object.hasOwn(given, project)) return deny("lane: no project of yours there");
		return allow({ granted: given[project]!.ticks.includes("rename") ? (["edit"] as const) : [] });
	});
};

export function serveHeavy(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(Heavy, (_params, self) => {
		const kept = self.document(Kept);
		const off = self.document(KeptOff);
		return {
			kept,
			off,
			set: ({ project, commands }, ctx) =>
				self.tx(async (tx) => {
					const { projects } = await tx.draft(kept);
					const said = commands.map((each) => each.trim().replace(/\s+/g, " ")).filter((each) => each !== "");
					const not = said.find((each) => !canBeHeavy(each));
					if (not !== undefined)
						throw invalid(
							"args",
							`"${not}" would match nothing: name only the command itself, as "npm test", without cd, variables, timeout, quotes or signs like && and |.`,
						);
					if (said.length === 0) delete projects[project];
					else projects[project] = [...new Set(said)];
					return null;
				}, ctx),
			turn: ({ project, id, on }, ctx) =>
				self.tx(async (tx) => {
					const { projects } = await tx.draft(off);
					const left = (projects[project] ?? []).filter((each) => each !== id);
					if (!on) left.push(id);
					if (left.length === 0) delete projects[project];
					else projects[project] = left;
					return null;
				}, ctx),
			of: async ({ session }, ctx) => {
				const none = { commands: [], off: [] };
				if ([kept, off].every(({ value }) => Object.keys(value.projects).length === 0)) return none;
				let at: WorkspaceId | null = session;
				while (at !== null) {
					const info: Reference<typeof Workspace>["info"]["value"] = (await ctx.get(Workspace, { workspace: at }))
						.info.value;
					if (!info.present) return none;
					if (info.kind === Project.name)
						return { commands: kept.value.projects[at] ?? [], off: offIn(off.value, at) };
					at = info.parent;
				}
				return none;
			},
		};
	});

	host.serve(
		HeavyCommands,
		({ project }, _principal, _admitted, self) => {
			const heavy = self.get(Heavy, {});
			return {
				commands: self.derive([heavy.kept], ([{ projects }]) => projects[project] ?? []),
				off: self.derive([heavy.off], ([off]) => offIn(off, project)),
				set: ({ commands }, ctx) => heavy.set({ project, commands }, ctx),
				turn: ({ id, on }, ctx) => heavy.turn({ project, id, on }, ctx),
			};
		},
		{ admit: byProject },
	);

	host.serve(
		HeavyHere,
		({ session }, _principal, _admitted, self) => {
			const heavy = self.get(Heavy, {});
			return { now: (_args, ctx) => heavy.of({ session }, ctx) };
		},
		{
			admit: ({ session }, principal) =>
				constant(
					principal.kind === "worker" && principal.session === session
						? allow({})
						: deny("lane: a session's own worker only"),
				),
		},
	);
}
