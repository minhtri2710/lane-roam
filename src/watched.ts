/**
 * `command` with a watcher before it. Node starts bash as the leader of a process group of its own, so a worker killed
 * outright leaves the command running: the watcher then kills the group. It starts only where the shell can see its
 * parent, is no child of the shell (a bare `wait` in the command doesn't wait for it), and ends with the shell.
 */
export const watched = (command: string) =>
	'(kill -0 "$PPID" && (while kill -0 "$PPID" && kill -0 "$$"; do sleep 1; done; kill -0 "$PPID" || ' +
	`kill -9 -- "-$$") &) </dev/null >/dev/null 2>&1\n${command}`;
