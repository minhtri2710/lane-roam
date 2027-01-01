import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { Connection, RemoteExecutionEnv, thingServer } from "@earendil-works/pi-roam/v1/server";
import { MachineHosts, machineStatus } from "@earendil-works/pi-roam/v1/server/environments";
import { CONNECTOR, Remote, socketOf } from "./contract.ts";
import { link } from "./link.ts";

export default defineFacet((host) => {
	thingServer(host, Remote, { implement: ({ thing, self }) => ({ status: machineStatus(self, thing) }) });
	contribute(host, CONNECTOR, (self) => {
		self.contribute(MachineHosts, {
			kind: Remote.name,
			connect: async (machine) => {
				const connection = new Connection({ transport: link(socketOf(machine)) });
				const { home } = await connection.info();
				return {
					host: {
						env: new RemoteExecutionEnv({ connection, id: machine, cwd: "/" }),
						home: home as never,
						hidden: [],
						platform: "posix",
						uploads: "/tmp/uploads",
						fetch,
					},
					close: () => void connection.close(),
				};
			},
		});
	});
});
