// The projects' heavy commands on the server: kept for good, set by people who may edit the project, read by the workers.
import {
	type Admit,
	allow,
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
	Workspace,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { callerOfPrincipal, givesTo, WorkspaceKindOf } from "@earendil-works/pi-roam/v1/server";
import { Commands, HeavyCommands, HeavyHere } from "../contract.ts";
import { lanePlugin } from "../plugin.ts";
import { canBeHeavy } from "./shell.ts";

const Projects = obj({ projects: map(Commands) });
const Kept = lanePlugin.document("heavy", {
	version: 1,
	schema: Projects,
	initial: () => ({ projects: {} }),
	persist: true,
	// Small, and rarely changed.
	checkpointWhen: () => true,
});

const Heavy = lanePlugin.local("heavy", {
	version: 1,
	params: {},
	members: {
		kept: Projects,
		set: method(obj({ project: WorkspaceId, commands: Commands })),
		of: method(obj({ session: SessionId }), Commands),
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
		return {
			kept,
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
			of: async ({ session }, ctx) => {
				if (Object.keys(kept.value.projects).length === 0) return [];
				let at: WorkspaceId | null = session;
				while (at !== null) {
					const info: Reference<typeof Workspace>["info"]["value"] = (await ctx.get(Workspace, { workspace: at }))
						.info.value;
					if (!info.present) return [];
					if (info.kind === Project.name) return kept.value.projects[at] ?? [];
					at = info.parent;
				}
				return [];
			},
		};
	});

	host.serve(
		HeavyCommands,
		({ project }, _principal, _admitted, self) => {
			const heavy = self.get(Heavy, {});
			return {
				commands: self.derive([heavy.kept], ([{ projects }]) => projects[project] ?? []),
				set: ({ commands }, ctx) => heavy.set({ project, commands }, ctx),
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
