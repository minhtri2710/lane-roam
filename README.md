# Heavy lane

One heavy command at a time per machine. When several agents start test suites or builds at once, everything gets slow
and tests fail for no reason of their own. With this plugin they take turns.

## Use

Agents get one tool, `run`, behind code mode in `beowulf__lane__tools`, and a line in their prompt that says when to
use it: for whole test suites, browser tests and full builds, and the whole suite once, before a merge, unless CI is about
to run it. It waits for its turn, runs the command with the agent's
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
| Vitest | `vitest`, `npx vitest run --coverage` | a file, `-t`, `--changed`, `--project`, `--config`, `related`, `--watch` |
| Playwright | `npx playwright test`, `… --workers=2` | a file, `-g`, `--project`, `--config`, `--last-failed`, `--ui` |
| Jest | `jest`, `npx jest --ci` | a file, `-t`, `--config`, `--onlyChanged`, `--watch` |
| npm, pnpm and yarn test | `npm test`, `npm run test`, `pnpm -r test` | `npm test -- one.test.ts`, `--filter web`, `-w web`, `test:unit` |
| cargo test | `cargo test`, `cargo test --workspace` | `-p one`, a name, `--test api`, `--lib` |
| cargo build | `cargo build`, `cargo build --release` | `-p one`, `--bin one`, `cargo check` |
| cargo clippy | `cargo clippy --all-targets` | `-p one` |
| go test ./... | `go test ./...`, `go test -race ./...` | `go test ./one/...`, `-run`, `-short` |

A word after the command that the plugin doesn't know lets it run with `bash`: it may choose a part, as another
settings file often does. `cd one && npm test` counts as a whole run, of what is in that folder.

A project's Settings, under Agent tools, Heavy lane, turn each default off there, and take a list of more heavy commands,
one per line: `npm run build`, `pnpm verify`. Editors of the project change them, others there see them; agents can
neither read nor change them, whatever their role. Of nested projects the nearest one counts.

- An entry is the words a command starts with, however npm and the like spell it: `npm test` also stands for
  `npm run test`. After a command of the tools above, or a script of npm, pnpm or yarn, a file or a filter still makes
  it a part, which runs with `bash`; of any other command every call counts. Leave out `cd`, variables, `timeout`,
  quotes and signs like `&&`: an entry with them would match nothing and is not saved.

### In the repository

`.pi/lane.json`, in the folder of a command or above it up to the root of its git repository, says what only the project
knows and goes with it to every machine. Every field may be left out (`reuse` and `writes`: [below](#a-pass-that-counts-again)):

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
- Another plugin that runs its checks with the agent's `bash` is refused too, and says so. A Swarm check that
  runs a whole suite records nothing then: put the suite in a heavy stage, which takes the lane, and only related tests in
  the check.
- An agent without the lane's tool can't run them at all; the refusal tells it to say so.

## Workers

A command in the lane gets a number of workers that fits the machine it runs on, this one or another, in `LANE_WORKERS`:

```text
workers = min(cores / 2, memory / 4 GB), rounded down, at least 1
```

Half the cores, since the agents, their editors and servers, or production, run beside the lane. Half the memory, at 2 GB
for each worker. A machine with 8 cores and 16 GB gives 4, one with 16 cores and 16 GB 4, one with 2 cores 1.

| Tool | Gets the number by | Left alone where |
| --- | --- | --- |
| Vitest | `VITEST_MAX_WORKERS` | the command or a file of the repository names workers, threads, forks or file parallelism |
| Cargo | `CARGO_BUILD_JOBS`, `RUST_TEST_THREADS` | a file of the repository names one of the two, or a `.cargo/config.toml` there, above it or in Cargo's home names `jobs` or includes another file |
| Go | `GOFLAGS=-p=…` | a file of the repository names `GOFLAGS`, or `go env GOFLAGS` says something |
| Jest, Playwright, `node --test` | nothing: they read no variable for it | always |

- A variable that is set already stays, and an option of the command wins (`cargo test -j 2`). The variables of Vitest and
  Cargo would beat the repository's settings, also a `fileParallelism: false` that keeps tests of one database apart. So
  a repository that sets anything of the kind anywhere gets none of them, for all its suites.
- Files of the repository are those that git tracks or would add, but Markdown and lock files, and of the ignored ones
  `.env*` and `vite*`.
- Vitest settings that come from a package outside the repository are not seen. Set `VITEST_MAX_WORKERS` there.
- For the others, and for a repository with settings of its own, let these read `LANE_WORKERS`. Outside the lane it is
  not set:

```ts
// playwright.config.ts; in vitest.config.ts the same as maxWorkers
workers: process.env.LANE_WORKERS ? Number(process.env.LANE_WORKERS) : undefined,
```

```json
"test": "node --test ${LANE_WORKERS:+--test-concurrency=$LANE_WORKERS}"
```

- A command whose folder isn't certain gets only `LANE_WORKERS`.

## A pass that counts again

By default every command runs each time it is asked for. No digest shows that a database, the network or the clock is as it
was, and the plugin can't tell which suite needs them. So a repository names in `.pi/lane.json` the commands that need
none, and vouches for that:

```json
{
	"reuse": ["npm run test:unit"],
	"writes": ["coverage", "node_modules/.vite"]
}
```

The lane then doesn't run such a command again while nothing changed since it passed. It answers with exit code 0 that this
is an earlier result, when it passed, and that `fresh: true` runs it anyway. All of these must be the same:

- the command, word for word, with nothing before or after it but `cd … &&`, `caffeinate -i` and `timeout N`; its folder
  and the machine
- the content and mode of every file that git tracks or would add, the commit, the branch and the index
- inode, size and times of every ignored file (`.env`, `node_modules`) and of what links lead to outside the repository
- all environment variables but the shell's own; versions of Node, npm, Rust and Go where the project uses them; path,
  size and times of the usual programs (`node`, `pnpm`, `cargo`, `python3`, …)
- git's settings, but those of branches and remotes, its tags, and what tools read outside the repository: `node_modules`, `package.json`, `tsconfig*.json`,
  `.npmrc`, `.cargo/config*` and the like in the folders above, `.npmrc` and Cargo's settings in the home folder

Anything else outside, as a settings file of another tool in the home folder, is the repository's to rule out.

`writes` names ignored folders, from the folder of `.pi`, that the command writes and doesn't read, which are left out. Without it a suite that writes
a cache into the repository never counts again. Files that git tracks count there too.

A command always runs when it failed, was cut off, or files changed while it ran, also if they were changed back; after a
day, or a start of Pi; and where not everything can be read, there is a submodule or another repository inside, or it takes
over a minute. Only the last run of a command in a folder counts,
whatever it ran on. The answer says in `notes` why a pass won't count. Commands with `build`, `ci`, `gate`, `deploy`, `migrate` and the
like in them can't be named; a script that hides such a thing behind another name is the repository's to leave out.

Kept are a digest, the time and the seconds, in the server's memory: no output, name or value.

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
- A plugin that judges `bash` commands sees two more lines before the command: the watcher's and the workers'.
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
