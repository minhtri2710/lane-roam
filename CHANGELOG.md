# Changelog

## [Unreleased]

- Fixed: a session could stop another session's command, or start beside it, by choosing the same id for its place.
- Fixed: after an update of the plugin a waiting command could start beside the one that ran. None starts now for five
  seconds, and a command whose turn went to another is ended instead of running on beside it.
- Fixed: after a short loss of the link to Pi, Stop no longer reached a running command.
- Fixed: `npm run link` made links that lead nowhere when Pi Roam is not installed; it says so now.

## [0.1.0]

- First version: the `run` tool, one line per machine, and the line in the coding app's rail with a stop for people.
