import { connect } from "node:net";
import type { Transport, TransportEvents } from "@earendil-works/pi-roam/v1/worker";

/** A connection to the daemon behind `path`. */
export const link = (path: string) => (token: string, events: TransportEvents) =>
	new Promise<Transport>((resolve, reject) => {
		const socket = connect(path);
		socket.on("error", reject);
		socket.on("connect", () => {
			socket.write(`${token}\n`);
			resolve({ write: (data) => void socket.write(data), close: () => void socket.end() });
		});
		socket.on("data", (chunk) => events.data(chunk));
		socket.on("close", () => events.end("the connection closed"));
	});
