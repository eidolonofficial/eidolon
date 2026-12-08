# FIX: a measured session would have carried the CLAUDE.md of the person who runs live-e2e

Date: 2026-12-07

## Symptom

Before the first paid run of the Wave 5 series, `/context` under the flags of a measured session (Claude Code 2.1.206
on Windows, `--setting-sources project`) listed `~/.claude/CLAUDE.md` as a project memory file of 861 tokens. The
project of that run sat in the temp folder of the system. Every session of every arm would have carried the working
rules of the person who ran the command, and those rules say much of what the two persona blocks under measurement
say. Point 1 of entry 3 of `docs/insights/INSIGHT-2026-12-07-doctrine-ablation.md` records it. The series ran with its
temp folder moved to a folder with nothing above it, and left the fix of the command for after the series.

## Cause

Claude Code reads `CLAUDE.md`, `CLAUDE.local.md` and `.claude/CLAUDE.md` in every folder above the one it starts in,
and `--setting-sources project` does not keep them out (seen on 2.1.206). `scripts/live-e2e.mjs` makes the project of
each run under `os.tmpdir()`. On Windows that folder is under the home folder, whose `.claude` folder holds the
person's own `CLAUDE.md`, so that file is above every project the command makes. On Linux and macOS the temp folder is
outside the home folder, and the defect shows only when `TMPDIR` points below a folder with instructions.

## Fix

`scripts/live-e2e.mjs`: `instructionsAbove(start)` lists those three files in `start` and in every folder above it,
and a `.claude/rules` folder that holds a `.md` file. Each mode (the proof, `--fixture seeded-defects` and `--setup`)
checks the temp folder right after the check of the command line and before it makes a project. When anything is
found, the run ends NOT RUN, exit 3, names what it found, and asks for `TEMP` and `TMP` (`TMPDIR` on Linux and macOS)
set to a folder with none above it. No session starts. The header of the script and its help name the new reason.

The rules folder is covered without having been seen loaded from above. A rule scoped to paths loads only when the
session reads a matching file, which a look at the context of a session at 0 turns cannot show, and the fixtures hold
source files that such a rule could match.

## Verification

- `scripts/live-e2e.test.mjs` has three new tests. The walker, on a planted tree, finds each kind of file at the start
  folder and above it, and nothing below it, no rules folder without a `.md` and no `.claude` folder without
  instructions. Each of the three modes, given a file above, ends NOT RUN with the file named and starts no session.
  The default check reads the temp folder of the moment: with `TEMP`, `TMP` and `TMPDIR` pointed below a planted
  `CLAUDE.md`, `--setup` ends NOT RUN before any session. With the default check replaced by one that finds nothing,
  that last test fails. The other tests of whole runs pass a check that finds nothing, since the machine that runs
  them may have instructions above its temp folder.
- The full suite: 312 tests, 312 pass, 0 skipped.
- On the machine that found the defect, the walker reports `~/.claude/CLAUDE.md` and `~/.claude/rules` above the
  default temp folder, and nothing above the folder on another drive that the series used. No paid session was started
  to show the passing side.

## Not changed here

The series also kept auto memory off (`CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`), kept out the connectors of the claude.ai
account (`ENABLE_CLAUDEAI_MCP_SERVERS=false`), passed on only the variables that a new terminal has, and set
`ANTHROPIC_MODEL` for the sessions that have no agent file (entries 3 and 4 of the record). The command does none of
these. A run started from inside a Claude Code session, or with auto memory or the connectors on, is not as clean as
the series was, and a session without an agent file runs on the default model of the command line, which changed
during the day of the series.

## What would catch it earlier

Look at what `/context` lists as memory files under the flags of a measured session, on each operating system, before
the first paid run. The series did, and that is how this was found before any session was paid for.
