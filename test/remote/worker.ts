import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { Connection, RemoteExecutionEnv } from "@earendil-works/pi-roam/v1/worker";
import { MachineEnvs } from "@earendil-works/pi-roam/v1/worker/environments";
import { thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { ENVS, Remote, socketOf } from "./contract.ts";
import { link } from "./link.ts";

export default defineFacet((host, self) => {
	thingHarness(self, Remote);
	contribute(host, ENVS, (part) => {
		const connections = part.open(
			async () => new Map<string, Connection>(),
			(all) => {
				for (const connection of all.values()) void connection.close();
			},
		);
		const none = () => {
			throw new Error("not in this test");
		};
		part.contribute(MachineEnvs, [
			{
				kind: Remote.name,
				env: async (machine, _workspace, location) => {
					const connection =
						connections.value.get(machine) ?? new Connection({ transport: link(socketOf(machine)) });
					connections.value.set(machine, connection);
					return new RemoteExecutionEnv({ connection, id: machine, cwd: location.folder });
				},
				process: none,
				fetch: none,
				uploads: async () => "/tmp/uploads",
			},
		]);
	});
});
