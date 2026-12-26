# Changelog

Versions follow [semantic versioning](https://semver.org).

## 2.1.2

- The same panel on Windows, with or without Git's Unix tools: folder sizes, Codex runs, and how and when each background command ended.
- Windows: commands run by the PowerShell tool update the Files card, and Codex runs started there show in Agents.
- A folder's size is now what its files add up to, not the disk space they take.

## 2.1.1

- Windows: the Files card follows the files Claude touches, and a second press shows the file in Explorer. Reported by [fujcam](https://github.com/fujcam) in [#12](https://github.com/TicoVillas/laterallus-cockpit/issues/12).

## 2.1.0

- Background: each command under whoever started it, and the finished ones in one line that opens.
- The commands of agents, and those that end mid-turn, now show how they ended instead of `?`.
- The current task has a small crab at work, and running commands a turning ring.

## 2.0.0

- **New name:** `laterallus-progress` is now `laterallus-cockpit`. [How to switch](docs/guide.md#coming-from-laterallus-progress).
- `/cockpit demo 38` holds the demo at a second.
- MIT license, a new README, a guide, and checks on every pull request.

## 1.5.0

- Tests card: the latest run, and its failures with their errors.

## 1.4.0

- The Agents card shows everyone at work and pages the finished.
- A thin rule in the band, between the task and the totals.

## 1.3.0 and 1.3.1

- The Files card follows Claude: folders open up to the file in use and its name lights up.
- The Usage rings spread across the card.

## 1.2.0

- The panel is called Laterallus Cockpit, and the band is simpler.

## 1.1.0

- Files card.

## 1.0.0

- One panel for the session, replacing the Timeline of the 0.x versions.
