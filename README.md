# Heavy lane

One heavy command at a time per machine. When several agents start test suites or builds at once, everything gets slow
and tests fail for no reason of their own. With this plugin they take turns.

## Use

Agents get one tool, `run`, behind code mode in `beowulf__lane__tools`, and a line in their prompt that says when to
use it: for whole test suites, browser tests and full builds. It waits for its turn, runs the command with the agent's
own `bash`, and answers what `bash` answers. Subagents and all sessions on a machine share its line, first come, first
served.

While a heavy command runs or waits, the coding app's rail shows the line of each machine: the session, the subagent if
one runs it, the command and its place. Those waiting are folded under "5 waiting". A leading `cd … &&`, `caffeinate -i`
and `timeout N` are left out of the command shown; press it, or point at it, to read the whole command. Of a command of
500 characters or more only the first 499 are kept, and the line says that it is cut. X stops a command that runs or
takes one out of the line; the agent is told that a person did it. After a press on X, or when the list moves, the other
or moved X take no press for 0.8 seconds, at most one, so that a double press stops one command. You need Stop on that
session. You see the command only if you may read the session; other sessions show without a name.

A place's Settings, under Agent tools, switches the tool off there.

### Heavy commands

Agents and subagents can't run a heavy command with `bash`: the call is refused and says to use the lane. From the start
that holds for whole runs of these, in every project and outside of one:

| Default | Held for the lane | Still runs with `bash` |
| --- | --- | --- |
| Vitest | `vitest`, `npx vitest run --coverage` | a file, `-t`, `--changed`, `--project`, `related`, `--watch` |
| Playwright | `npx playwright test`, `… --workers=2` | a file, `-g`, `--project`, `--last-failed`, `--ui` |
| Jest | `jest`, `npx jest --ci` | a file, `-t`, `--onlyChanged`, `--watch` |
| npm, pnpm and yarn test | `npm test`, `npm run test`, `pnpm -r test` | `npm test -- one.test.ts`, `--filter web`, `-w web`, `test:unit` |
| cargo test | `cargo test`, `cargo test --workspace` | `-p one`, a name, `--test api`, `--lib` |
| cargo build | `cargo build`, `cargo build --release` | `-p one`, `--bin one`, `cargo check` |
| cargo clippy | `cargo clippy --all-targets` | `-p one` |
| go test ./... | `go test ./...`, `go test -race ./...` | `go test ./one/...`, `-run`, `-short` |

A word after the command that the plugin doesn't know lets it run with `bash`: it may choose a part. `cd one && npm test`
counts as a whole run, of what is in that folder.

A project's Settings, under Agent tools, Heavy lane, turn each default off there, and take a list of more heavy commands,
one per line: `npm run build`, `pnpm verify`. Editors of the project change them, others there see them; agents can
neither read nor change them, whatever their role. Of nested projects the nearest one counts.

- An entry is the words a command starts with, however npm and the like spell it: `npm test` also stands for
  `npm run test`. After a command of the tools above, or a script of npm, pnpm or yarn, a file or a filter still makes
  it a part, which runs with `bash`; of any other command every call counts. Leave out `cd`, variables, `timeout`,
  quotes and signs like `&&`: an entry with them would match nothing and is not saved.
### In the repository

`.pi/lane.json`, in the folder of a command or above it up to the root of its git repository, says what only the project
knows and goes with it to every machine. Every field may be left out:

```json
{
	"quick": "pnpm vitest run --changed",
	"full": "pnpm verify",
	"heavy": ["pnpm e2e", "pnpm test:integration"]
}
```

- `quick`: what to run while changing code. A refusal names it.
- `full`: the whole suite, once before a merge. It is heavy too.
- `heavy`: more heavy commands, for scripts whose name doesn't show it. Same rules as for the project's own list.

The file only adds: it takes away no default and nothing that people listed. The nearest file counts, alone. One that can't
be used holds nothing back and breaks no command; the agents' prompt and a refusal say what is wrong with it. It is not
read for a command whose folder isn't certain (`cd $DIR && …`, two `cd`, `pnpm -C`).

### What is found, and what passes

- A heavy command is found in each part of a chain, a subshell or `$(…)`, also after `cd … &&`, variables, `env`, `timeout`,
  `caffeinate`, `nice`, `time`, `nohup`, `exec` and `command`. A command that only names it, as `rg "npm test"` or
  `git commit -m "npm test"`, runs.
- This keeps order, it is no lock. What runs a heavy command in a roundabout way passes: a script, a Makefile, an alias,
  `bash -c "…"`, `xargs`, a terminal that an agent opens. So does a command that can't be read, one with `case`, and any
  command while the server doesn't answer. A session that is moved out of the project leaves its list.
- Commands that people type themselves are never refused.
- Another plugin that runs its checks with the agent's `bash` is refused too, and says so.
- An agent without the lane's tool can't run them at all; the refusal tells it to say so.

## When the lane is free again

A place in the line is an object that the session's worker holds on the server for as long as the call runs. Nothing is
stored, so nothing stale can stay behind: the place goes when the command ends, fails, runs out of time or is stopped,
and also when the worker or Pi itself stops, restarts or crashes.

A worker that is killed outright leaves its command running. So each command gets a small watcher that kills it within
about a second once its worker is gone, and each command starts two seconds after its turn comes.

### On another machine

The watcher can't see a worker from another machine, and the link may be lost while the command runs on. Pi's own daemon
there (pi-env) and the worker send each other a sign of life every 5 seconds. When the daemon hears nothing for 30
seconds, by its own clock, it kills the commands it runs. So a short loss of the network harms no command, a long one ends it.

The server therefore remembers which command it let start there. The next one starts at once when the command's exit code
arrived. Otherwise (a killed worker, a lost link, a stop, a timeout) it starts 45 seconds after the place in the line went:
the daemon's 30 and 15 to spare for its checks and a slow link. The server counts them itself; the clocks of the two
machines are never compared. For the same 45 seconds after a start of Pi, and after the update that brings this, no
command starts on another machine. The daemon writes no file for this.

## Good to know

- A command may run for an hour unless the agent gives another `timeout`. Waiting in line does not count.
- The agents are told to use the lane; only a project's heavy commands are kept out of plain `bash`. Commands people
  start themselves are not in the line either.
- A plugin that judges `bash` commands sees one more line before the command: the watcher's.
- A command that waits for a person's yes, because such a plugin asks, keeps the lane until it is answered or stopped,
  and its `timeout` counts only from the yes.
- The watcher needs a machine where Pi Roam starts `bash` itself, on macOS or Linux.
- The lane is free once the command's shell ends. What it left in the background (`npm test &`) runs on beside the next
  one, here and on another machine; the agents are told not to do that.
- On another machine two commands can still meet when that machine slept or its daemon was frozen or killed outright, as
  no one there counts the 30 seconds then, or when Pi knows it under two connections, which are two lines. A kind of
  machine of another plugin whose commands don't run through pi-env gives no such promise.
- A worker that is frozen, not dead, is taken as gone after about 30 seconds: the next command then starts while the
  frozen worker's command still runs. Once that worker is back its command is ended, and its agent is told to run it
  again.
- A command that moves a process into a process group of its own (`setsid`, some daemons) takes it out of the watcher's
  reach, as it does for `bash`.
- After an update of this plugin the running command keeps its place; those waiting may change order.
  For five seconds after an update or a start of Pi no command starts, so that one that still runs can say so.

## Different from the lane in bb-bots

- No command line with a process id, no waiting in rounds and no exit code 75: one tool call waits and runs.
- No load figures of the machine beside the line.

## Develop

```sh
npm install --ignore-scripts
npm run link
npm run check
npm test
```

The page tests need Chrome or Chromium; `CHROMIUM_BIN` names one they do not find by themselves.
