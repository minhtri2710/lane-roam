// A plugin that remote.test.ts makes: a machine whose commands run through a real daemon of Pi's (pi-env), over a socket
// of the test's, which can lose a connection without either end being told.
import { type IdOf, obj, plugin } from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";

const remotePlugin = plugin("beowulf.test-remote");
export const CONNECTOR = remotePlugin.id("connector");
export const ENVS = remotePlugin.id("envs");

export const Remote = remotePlugin.thing("machine", {
	implements: Machine,
	version: 1,
	input: obj({}),
	ticks: {},
});
export type RemoteId = IdOf<typeof Remote>;

/** Where the test listens for machine `id`. Short: the path of a socket is limited. */
export const socketOf = (id: string) => `${process.env.LANE_TEST_NET}/${id.slice(-12)}`;
