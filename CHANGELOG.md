# Changelog

## [Unreleased]

- Added: agents can't run whole suites and builds of Vitest, Playwright, Jest, npm, pnpm and yarn test, Cargo and Go with
  `bash`, and are told to use the lane. A run of one file, a filter or a package still passes. People turn each of these
  off in a project's settings.
- Added: a repository names its quick check, its whole suite and more heavy commands in `.pi/lane.json`.
- Added: a command in the lane is told how many workers fit its machine: Vitest, Cargo and Go by their own variables,
  others by `LANE_WORKERS`, which a project's settings can read. A number set already stays.
- Added: a repository can name commands in `.pi/lane.json` whose pass counts again while nothing they depend on changed.
- Changed: the agents' prompt also says to run only the related tests while changing code, and the whole suite once.
- Added: a project's heavy commands. People list more of them in its settings.
- Fixed: on another machine a command could start beside one whose worker was killed, whose link was lost, or that was
  stopped or ran out of time without the machine hearing of it. The next one now waits 45 seconds unless the command's
  exit code arrived.
- Added: the line names the subagent that runs a command.
- Changed: those waiting are folded under "5 waiting", and a leading `cd … &&`, `caffeinate -i` and `timeout N` are left
  out of the command shown. What runs is unchanged.
- Added: a press on a command, also by finger or key, shows the whole of it.
- Fixed: a double press on X could stop the next command too.
- Fixed: a command cut at 500 characters did not say so.
- Changed: on touch screens the line's buttons and links are at least 44 px high.
- Fixed: a session could stop another session's command, or start beside it, by choosing the same id for its place.
- Fixed: after an update of the plugin a waiting command could start beside the one that ran. None starts now for five
  seconds, and a command whose turn went to another is ended instead of running on beside it.
- Fixed: a command that said nothing for more than about seven seconds after an update of the plugin could be overlapped by
  the next. The server now remembers across an update who runs. The first update to this version still relies on the five
  seconds above, so make it while the lane is empty.
- Fixed: after a short loss of the link to Pi, Stop no longer reached a running command.
- Fixed: `npm run link` made links that lead nowhere when Pi Roam is not installed; it says so now.
- Fixed: a command with a carriage return, a form feed or a no-break space outside quotes, as `echo ok\r\n`, hung the
  session. These are now a part of the word, as in bash.
- Fixed: a `cd` with a few dozen redirections in a row, as `>&>>&>…`, hung the session.
- Fixed: a pass never counted again where git tracks a file in a folder named in `writes`, as `coverage/.gitkeep`.

## [0.1.0]

- First version: the `run` tool, one line per machine, and the line in the coding app's rail with a stop for people.
