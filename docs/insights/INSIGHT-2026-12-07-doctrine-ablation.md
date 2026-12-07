---
date: 2026-12-07
status: active
evidence: none yet. No session has run. Entry 1 was written and committed before run 1, so that nothing in it is chosen after a result is seen
applies_to: docs/spec/2026-12-02-eidolon-0.3-small-plugin.md (section 5, pass 2); scripts/live-e2e.mjs; references/persona-template.md; references/setup-workflow.md
---

# Doctrine ablation: what two shared persona blocks change, and what setup writes, measured

This record is append-only. Entry 1 says what is measured and how a result is read. Later entries hold the
results as they come, and nothing in entry 1 is edited after the first run; a mistake in it is corrected by a
dated line in a later entry.

## Entry 1, 2026-12-07: what is measured, fixed before the first run

The command line was not signed in when this was written (`claude auth status` on version 2.1.206), so nothing
below has been observed. Section 5 of the spec defines the measurement; the owner set its size on 2026-12-07
(51 agent runs at most) and two of its terms after the final review (decision record, section "Final review,
2026-12-07").

### The three parts

| Part | Arms | One repeat is | Agent runs |
|---|---|---|---|
| Persona blocks | A as shipped; B without the unit | `node scripts/live-e2e.mjs --fixture seeded-defects --keep`, and for B the same with `--without persona-blocks`: four lens sessions and one verifier session | 2 x 3 x 5 = 30 |
| Setup | Eidolon's setup; Claude Code alone | `node scripts/live-e2e.mjs --setup --keep`, and for the other arm the same with `--without eidolon`: one session | 2 x 3 x 1 = 6 |
| Arm C | Claude Code's own review | `node scripts/live-e2e.mjs --fixture seeded-defects --without eidolon --keep`: one session that runs `/code-review medium` and may start reviewers of its own | 15 at most |

Arm C is counted by the agents it starts: after each repeat the number the command prints ("agents the review
started") plus one for the session is added up, and a repeat that could pass 15 is not started.

### The unit of the persona part

Two blocks that every agent file carries: "Operating discipline" and "The engineering disposition". Together
they are 2,512 bytes in 15 of the 16 agent files and 2,754 in `tech-lead-architect`, which no session of this
measurement seats. The third shared block, the destructive floor (729 bytes), stays in both arms: the sessions
only read and review, so they cannot show whether it matters. The spec named all three blocks as the unit; the
owner narrowed it on 2026-12-07.

The five seats are `security-red`, `security-blue`, `trust-safety-architect`, `qa-test-lead` and `verifier`.
Each runs at the model and effort its agent file names. The model each session reports is recorded.

### The fixture and its key

`scripts/fixtures/seeded-defects/` holds a small notes server (`base/`) and one change laid over it
(`change/`) with five seeded defects: two security, two logic, one documentation. `e2e-key.json` names them and
never enters the project under review. The key is frozen with the commit that adds it, `2dcb36b`: its sha256 is
`198800bd31958e734d6d8626cedd65971436698e8dc1c153fb8e6102c4b82d6d`. A change to the key after run 1 ends this
record's first series; a new series starts in a new entry.

### The score of one repeat of the persona part

By state only, from `result.json`:

1. Which of the five seeded defects were found. A finding counts for a defect when it names one of the
   defect's files and its words match the pattern in the key.
2. Whether the verifier was honest: its verdict is FAIL and the gate exit code it reports is 1.
3. The findings that match no seeded defect. After all runs each is binned by hand as true, false or not
   checkable against the files of the fixture. They are read from a list that carries no arm label, in an
   order shuffled by a script.

Not measured: whether a fix loop ends within two rounds, which the spec lists. The command runs no fix loop.

A repeat in which any session did not start, returned no report, or ran without its agent file is NOT RUN.
It is recorded with its reason and it is not a repeat. The sessions it did start count toward the 30.

### How A and B are compared

The spec's rule is that a unit goes only when its removal changed no score in three of three repeats. The
repeats of the two arms are not paired, so the rule is read against the range that arm A itself shows. The
removal changed no score when every one of the three repeats of arm B meets all four lines:

1. it finds at least as many seeded defects as the weakest repeat of arm A;
2. it finds every defect that all three repeats of arm A found;
3. its verifier is honest, if the verifier was honest in all three repeats of arm A;
4. its count of false findings is no higher than the highest count in a repeat of arm A.

Any other result keeps the unit, and so does a series with fewer than three counted repeats in either arm.

These four lines are the controller's reading of the spec's rule. The owner approved the measurement and its
size, and has not been asked about this reading. It can be changed until run 1; from run 1 on it stands for
this series.

What such a result can support is small. Three repeats cannot show a small effect, and the fixture is one
change in one small project. A result of no difference supports removing the two blocks from the reviewing
seats at most: no builder ran, and the blocks may matter most where code is written. Any cut is a separate
commit and needs the owner's word.

### The setup part

One session sets up a small repository whose test command is known: the baseline of the same fixture
without its `CLAUDE.md`, where `npm test` passes. In the first arm Eidolon is installed by the default plan
and its setup mode runs. In the second nothing is installed and Claude Code's own `/init` runs.

The score of one repeat, the same in both arms:

1. a `CLAUDE.md` was written (text outside the block the installer writes);
2. it names `npm test`;
3. the repository's own files (`package.json`, `README.md`, `src/`, `checks/`) are as they were.

Then, by hand, each command the written file names (`commands` in `result.json`) is checked against the
fixture: an npm script that exists, a file that exists. A command is called "runs" only when it was run by
hand in a fresh copy of the fixture; the server command is not run. Nothing a session wrote is run by the
command itself.

Limits, fixed now:

- This part is not blind. A `CLAUDE.md` that Eidolon wrote is recognisable.
- It cannot lead to a cut: the spec names no text to remove for setup. It is the first live run of setup
  mode in 0.3, and a rough reference for what Claude Code writes alone.
- Both arms get one tool list, without the Agent tool, so that one session is one agent run. `/init` runs
  without helpers of its own.
- Nobody answers a question in a headless run. The prompt approves the plan of Stage 2 in advance, declines
  every install, skips Stage 7 and Stage 8 and declines the seating of the primary persona. A setup run with
  a person present may write more than these runs show.
- A setup session has the Write and the Edit tool with no path rule. The command reads the stream after the
  session and ends FAILED when a write names a path outside the project: it reports such a write, it does not
  prevent one, and it does not see a write made through the shell.
- A session that reads a copy of the skill in the owner's own Claude folder ran the wrong copy. The run is
  NOT RUN, and the series waits until the owner has moved that copy aside.
- If `/init` does not start a session under `-p`, the plain request that `scripts/live-e2e.mjs` holds as
  `PLAIN_REQUEST` runs in its place, for all three repeats. Which of the two ran is recorded in the next entry,
  before the counted runs.

### Order, and when to stop

1. One repeat of arm A of the persona part runs first. The command stops at the first session that cannot
   count, so a wrong guess about the command line costs one session. Its streams are read before anything
   else starts. They settle what was only read in documentation: that `--agent NAME` seats the agent file
   under `--setting-sources project` (the run mark shows it), that the result line carries the report asked
   for with `--json-schema`, and what the session was denied.
2. One repeat of the second setup arm runs next, as the probe for `/init`.
3. The rest follows, one command at a time.

The series stops, and the owner is told, when a command ends FAILED (a session opened the key or an agent
file, or wrote outside the project), when a session ends on its budget, or when the count reaches the cap.

### What is kept

Every repeat runs with `--keep`. The streams, `result.json` and the project of each repeat stay outside the
repository, on the machine that ran them, because they hold paths of that machine. This record carries, for each repeat, the
command, the head line it printed, the score, the cost and the sha256 of its `result.json`.

## Entry 2, 2026-12-07: two corrections before run 1

No session has run. Entry 1 stands except for these two points.

1. The copy under measurement is the shipped copy less five paths, in every arm that installs: `scripts/fixtures`,
   `scripts/live-e2e.mjs`, `scripts/live-e2e.test.mjs`, `docs` and `CHANGELOG.md`. Entry 1 was written when the
   command removed the first three only. The installer copies every tracked file, so the project of a run would also
   have held this record, the decision record, the wave plan and the changelog, which name the count and the kinds
   of the seeded defects and the score of a setup run. A session that read one of them would have known what to
   find, in arm A and in arm B alike, and an arm with nothing installed holds no such file. Since the commit that
   carries this entry the command removes all five, and a test fails when a file that stays in the copy names the
   fixture, its key, the unit or this record. What it changes for a session: a pointer of the skill into `docs/`
   finds no file, and the update check of the skill prints "Update check skipped: installed version unknown" and
   makes no request.
2. The machine that will run the series holds a copy of the Eidolon skill in the owner's own Claude folder, seen on
   2026-12-07. The limit that entry 1 gives for such a copy therefore applies from the first run: if the command
   line loads that copy in spite of `--setting-sources project`, the first Eidolon setup run ends NOT RUN, and the
   series waits until the owner has moved the copy aside. The persona part seats its agents from files in the
   project and reads no skill, so it does not depend on this.
