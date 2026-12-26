# Guide

Everything the cockpit shows, what it reads and where it falls short. For the short version, see the [README](../README.md).

## Commands

| Command | What it does |
| --- | --- |
| `/cockpit` | Opens the panel again after you close it |
| `/cockpit demo` | Plays every state in 75 seconds, with sample data |
| `/cockpit demo 38` | Holds the demo at second 38, to look at one state or take a screenshot |
| `/cockpit stop` | Ends the demo and goes back to your session |

## The panel

- **Folder:** the session's folder and branch, with its changes and what is ahead or behind, and the buttons of the Files card.
- **Header:** working, waiting for you or idle, with the model, its effort and the current action.
- **Usage:** context and the 5-hour and 7-day limits. The mark on a ring is where even use would be by now; ⚠ means the limit runs out before it resets, at the window's average rate.
- **Tasks:** always in sight. The last list stays until another replaces it, with the time each task took and the agents working under it. With no list, it shows the latest actions.
- **Files:** the project's tree with git marks, lines changed and sizes. It shows 15 rows, and more on demand. A press opens a folder; two presses open a file in its default app. It follows Claude and its agents: the folders above a file they touch open, the rows move to it and a light runs across its name, purple when read, orange when written, green when committed. About 10 seconds after the last touch, the folders the mod opened close again; yours stay as you left them. The buttons at the top go up a folder, come back, show or hide hidden files, switch sizes and ages, show only the files touched this session, fold the tree, stop following and refresh. The choices for hidden files, sizes and following are kept for your next sessions.
- **Tests:** shows up once a command runs tests: how many failed and passed in the latest run, and the failures by name, 5 at a time. A press on one shows its error. It reads the output of vitest, jest, pytest, cargo, go, bun, deno and `claude plugin test`, alone or behind a package script, in the foreground or the background, by Claude or an agent. A run whose output has no summary, as when a filter cuts it, does not show, and tests started by a script of your own are not recognized.
- **Agents:** this round's agents and Codex runs. Every one at work shows, in fewer lines each when there are more than 6. The finished ones fill the places left up to 6, at most 4 at a time; the arrows go through the rest. With 6 or more at work only their count shows, and a press lists them. A round starts with each request of yours.
- **Background:** commands, monitors and workflows, under whoever started them. A failure stays in sight until your next request; the others go to one line, `Done`, that opens. `?` marks one that ended with no recorded result, such as a process a command left behind.
- **Task history:** past lists and the background commands of earlier requests.
- **Agent history:** agents and Codex runs from earlier rounds.

**Marks:** `●` running, `✓` worked, `✗` failed, `–` stopped, `?` ended without reporting a result.

**Agent bars** fill from left to right. An agent that keeps its own task list shows its exact progress. For the others it is an estimate, based on how long earlier agents of that kind took in this session; only a finished agent fills the bar.

## The band

The current task, with its progress bar, and, under a thin rule, one line with what the session has used: the tokens spent by Claude, by its agents and by Codex, then how much of the 5-hour and 7-day limits is gone. Tokens are new input, cache writes and output, not cache reads. A limit changes color as it fills, and ⚠ means it runs out before it resets. Agents have their rows in the panel.

## Options

`showCost` (off): shows Claude Code's dollar estimate. Within your plan's included usage it is not a charge.

## What it accesses

It only watches: it changes and blocks no tool, uses no network and calls no model. For the Files card it lists the folders in sight, runs read-only git commands, checks when changed files were last written, and adds up the sizes in folders; it never reads a file's contents, and opens one only when you press it twice (on Windows it shows the file in Explorer instead). For the Tests card it reads what a test command printed, from the file Claude Code saved when it ran in the background or was cut short, and keeps the errors only for the session. It reads the Codex plugin's records and Codex's own session for a run's step, model and tokens. For how a background command ended, it looks in the session's own transcript for that command's notice; on Linux, `/proc` also tells when the command is over. Of a command it shows the description or the program's name, never the arguments.

## Known limits

- Notices of an agent's commands, and on a Team or Enterprise account those that land mid-turn, do not reach mods. The panel finds them in the transcript, a few seconds later.
- The `/proc` check works on Linux only. Elsewhere, a command ends in the panel when its notice is recorded, even if it left a process running.
- The crab and the rings rest when your system asks for less motion; the app's own motion setting does not reach them.
- The Files card sees changes made outside Claude within about 10 seconds. Folder sizes are measured once, until you refresh, and never for your home folder or above. After a shell command, the files lit are those git lists as changed and that were written since it began, so one you save meanwhile lights up too; files a command only reads, or that git ignores, do not. With over 300 changed files, or outside git, commands light nothing.
- When Claude itself writes twice in a row in another git repository, the tree goes there; the home button brings it back.
- The names are lit but still in the terminal, with more than four at once, when the window is in the background, and when you ask for less motion.
- What ran before the mod loaded is not counted.
- Like any mod that watches tools, it keeps web searches from moving to the background.

## Coming from laterallus-progress

Up to 1.5.0 the mod was called `laterallus-progress`. It is the same mod under a new name, so install it once more and remove the old one, or you will see two panels:

```bash
claude plugin uninstall laterallus-progress@laterallus-progress
```

The choices for hidden files, sizes and following start over.
