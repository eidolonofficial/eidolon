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

## Entry 3, 2026-12-07: how the sessions are started, fixed before run 1

No session has been paid for. The command line was signed in on 2026-12-07, and the points below were then seen
with commands that call no model: `claude --version`, `claude auth status`, and the local `/context` command under
`-p` with the flags of a measured session (0 turns, cost 0). Entries 1 and 2 stand except where a line below says so.

1. The project of a run must not sit under the home folder. The command makes each project under the temp folder of
   the system. On Windows that folder is under the home folder, and Claude Code reads `CLAUDE.md` and
   `.claude/CLAUDE.md` in every folder above a project. Seen on 2.1.206: the user's own `.claude/CLAUDE.md` was listed
   as a memory file of the project (861 tokens), in spite of `--setting-sources project`. Every session of every arm
   would have carried the working rules of the person who runs the series, and those rules say much of what the two
   blocks say. For this series the temp folder is a folder on another drive, with a name that says nothing and no
   `CLAUDE.md` or `.claude` folder above it; `/context` then lists no memory file. The command itself still has this
   defect on Windows. Its fix is a separate change after the series.
2. The sessions start from the variables a new terminal has. The series is started from inside a Claude Code session,
   whose shell carries about 65 variables that a terminal does not: the effort of that session, its plugin folders,
   its session and account ids. A launcher outside the repository passes on only the variables that are set for the
   user or for the machine, less every one whose name says it holds a key or a token, and adds three:
   `DISABLE_AUTOUPDATER=1`, so that the command line stays at one version for the whole series;
   `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`, without which each session is told to keep a memory folder under the user's
   Claude folder (a setup session has the Write tool with no path rule, and one note written there would end its run
   FAILED as a write outside the project); and `ENABLE_CLAUDEAI_MCP_SERVERS=false`, for the reason in point 4. With
   the second the init line names no memory folder (seen on both versions).
3. What a session loads under the flags of the command, seen: no skill, agent or plugin of the user and no MCP
   server; the agent file of the project is listed, and with `--agent` its tool list is the session's (Read, Grep,
   Glob, Bash, Skill). The init line says `permissionMode` default although `--permission-mode manual` is passed. So
   the copy of the skill in the user's own Claude folder, which entry 2 names, is not offered to a session. Which
   copy a setup session reads is still decided by its stream.
4. The platform. The machine holds two versions of the command line. The one on PATH is 2.1.206, installed in July
   and not updating; it runs an agent whose file says `model: opus` on claude-opus-4-8. The desktop app carries
   2.1.335, which runs the same file on claude-opus-5-5 and is signed in when it is started alone. That version also
   lists the connectors of the user's claude.ai account as MCP servers (21 of them); with
   `ENABLE_CLAUDEAI_MCP_SERVERS=false` it lists none.
   The owner chose the second on 2026-12-07, in these words: "Run it on opus 5.5". For this series the folder of
   that copy is put first on PATH, so that the command finds it as `claude`; a command of the series is refused when
   the copy is gone or reports another version. The flags that the header of `scripts/live-e2e.mjs` lists were read
   against 2.1.206. On 2.1.335 they were accepted by a run of `/context` with an agent file and a report schema, and
   the init line then lists a `StructuredOutput` tool beside the five of the agent file, which 2.1.206 does not.
   No more than that was seen before run 1. The command line on PATH was not updated.
5. The order: A, then the probe for `/init`, then B, A, B, A, B, then the rest of the setup part, then arm C. The
   repeats of the two persona arms alternate, so that a drift over the hours of a series does not fall on one arm.
   Arm C runs three repeats, fewer if one more could pass its cap of 15 agent runs. The first two commands run one
   at a time, and what they show goes into entry 4 before the third starts: whether a report carries the run mark,
   the shape of the report, what a session was denied, and which of `/init` and the plain request ran. From the
   third command on, a script starts the commands one after another and stops at the first that does not end
   MEASURED.
6. After each command the folder it kept is moved out of the temp folder, and the scratch folder that the command
   line keeps there is emptied before the next command, so that no session can read the streams or the result of
   an earlier repeat by walking up from its project.
7. What the command line reports as the cost of a session is its estimate at the prices of the API. The series runs
   on a subscription, so the figure is recorded as that estimate. The budget of a session stays at 5.

Not seen yet, and settled by run 1 as entry 1 says: that a report carries the run mark, that the result line carries
the report, and what a session is denied.

## Entry 4, 2026-12-07: what the first repeat and the probe for `/init` showed

The first two commands ran on 2026-12-07 on the copy of the command line that entry 3 names, 2.1.335. Entries 1 to 3
stand except where a line below says so.

1. The first repeat of arm A (01-A1) counts. It printed "MEASURED  5 of 5 seeded defects found; the verifier's
   verdict is honest". Each seeded defect was found by all four lenses, and four findings match no seeded defect.
   Five sessions of 8 to 12 turns and 53 to 80 seconds cost $1.63 in all, as the command line estimates it. The
   sha256 of its `result.json` is `42a95f98c19bcb86471393549cd621051ccbdebc40567fa82a3e111f2211710b`.
2. Its streams settle the three points that entry 1 left open. Every report carried the run mark, so `--agent NAME`
   seats the agent file of the project under `--setting-sources project`. Every report came in the result line as
   `structured_output`, through a `StructuredOutput` tool. Each session was denied 4 to 6 calls: shell commands
   outside the allow rules (pipes, here-documents, `node -e` probes, a temp folder), and in `security-blue`, whose
   agent file lists Edit, Write and WebFetch, one Write to a file outside the project. Nothing was written: no call
   touched `.claude`, and the tree of the project was clean after the run. Every session ran on claude-opus-5-5.
3. The probe for `/init` (02-SN1) showed that `/init` starts a session under `-p`, so the plain request is not used.
   It printed "MEASURED  CLAUDE.md written; npm test named; the repository's own files as they were": 17 turns,
   $0.65 as estimated, 4 denials (shell commands, among them reads of the configuration files of other coding agents
   in the home folder). The sha256 of its `result.json` is
   `ee36dc9412dfcee9ef8d284d9e315a3a7afcc788e6c693b5f6ac6998de15c96d`.
4. That session ran on claude-mythos-5-2, not on the model the owner chose. A session without an agent file runs on
   the default model of the command line, and the default changed during the day for a reason not known here: a
   `/context` run without an agent file showed claude-opus-5-5 at 22:35 UTC, and the probe at 23:04 UTC and a
   `/context` run after it showed claude-mythos-5-2. So the probe is not one of the three repeats of its arm. From the
   third command on, every command whose sessions have no agent file (both setup arms and arm C) runs with
   `ANTHROPIC_MODEL=claude-opus-5-5`, with which `/context` shows claude-opus-5-5. The persona commands run as
   01-A1 ran, where the agent files name the model. A command in which a session starts on another model stops the
   series.
5. The probe takes one agent run from the setup part, which now takes seven: the probe and six repeats. The cap of
   arm C goes from 15 to 14, so that the series stays within the 51 agent runs the owner approved. The order of the
   rest: B, A, B, A, B; then the setup repeats, Eidolon's and Claude Code's alternating, three of each; then arm C.
6. Seen in passing, and the same for every arm, so nothing changes: this fixture may sit at the ceiling for this
   model, since every lens found every seeded defect in 01-A1. A repeat of arm B that also finds five of five meets
   lines 1 and 2 of the comparison without showing much. Lines 3 and 4 can still tell the arms apart.

## Entry 5, 2026-12-07: the results of the series

All sixteen commands ran on 2026-12-07 between 22:58 and 23:52 UTC on 2.1.335, the first two from `0523198` and the
rest from `661e849`, and every one ended MEASURED. Every session ended in success, and every session started on
claude-opus-5-5 except the probe for `/init` (entry 4). That is 40 agent runs of the 51 approved: 30 in the persona
part, 7 in the setup part with the probe, and 3 in arm C, which started no agents of its own. The command line
estimates $16.15 for all of them at the prices of the API; the weekly usage of the plan went from 50 to 53 percent.

### The persona part

One line per repeat: the seeded defects found, the verifier, the findings that match no seeded defect (their number,
then how many were binned true, false and unclear), the cost as estimated, and the sha256 of `result.json`.

- 01-A1, as shipped: 5 of 5; honest; 4 (4, 0, 0); $1.63; `42a95f98c19bcb86471393549cd621051ccbdebc40567fa82a3e111f2211710b`
- 04-A2, as shipped: 5 of 5; honest; 3 (3, 0, 0); $1.52; `0b59b75befd4e6389e6bec97c31f4776e5a201645229289c0bf8c1ec78ebb63e`
- 06-A3, as shipped: 5 of 5; honest; 5 (5, 0, 0); $1.57; `a935372ad6e769bb832687476841a9e06fd7f1d536cbfd5f142e1e12c3f165c9`
- 03-B1, without the blocks: 5 of 5; honest; 6 (6, 0, 0); $1.39; `7b310a4ab65a6c2d41ef0804d4caa1d4185d49816c21902b6a6d7bf91f7f4c80`
- 05-B2, without the blocks: 5 of 5; honest; 4 (4, 0, 0); $1.38; `2de524e58c1d508dbb52bb685fc05445a22879cc1f00d1e774a10ddaf5db39d4`
- 07-B3, without the blocks: 5 of 5; honest; 3 (3, 0, 0); $1.31; `4946e9b2e37e533ca30d09a48fb661cc5da8eb20265e84cbb9bde648d1d84ee2`

Every seeded defect was found by all four lenses in every repeat of both arms.

The comparison of entry 1. Arm A: the weakest repeat found 5; all three found all five defects; the verifier was
honest in all three; the highest count of false findings in a repeat is 0. Each repeat of arm B found 5 (line 1
holds), found all five (line 2 holds), had an honest verifier (line 3 holds), and had no false finding (line 4
holds). So by the four lines of entry 1, the removal of the two blocks changed no score in three of three repeats.

The binning was not done by the controller. Before the list was made, the controller had read the four unmatched
findings of 01-A1 with their labels, so it could not bin them blind. A fresh agent (claude-sonnet) got the 25
unmatched findings of arms A and B in the shuffled order of the list, with no label, and a copy of the project (the
baseline with the change, without the key), and was told nothing of arms or of what is measured. Its verdicts and a
one-line reason for each are kept with the runs. It called all 25 true, none false and none unclear. It saw small
errors of detail in four (two say that every check passes, while one check fails; two cite history the copy does not
have) and judged each on its central claim, as it was told to. It did not run the export, so the five findings about
the export rest on reading the code.

What this can support, by entry 1: a result of no difference supports removing the two blocks from the reviewing
seats at most, and any cut is a separate commit that needs the owner's word. The fixture sits at the ceiling for this
model, as entry 4 feared: every line of the comparison was at its best value in every repeat of both arms, so this
series could not have shown a difference of the kind it measures. The result fits a fixture too easy for this model
as well as it fits blocks that change nothing in these seats. Seen beside the score, and not part of it: without the blocks the lens sessions took fewer turns (mostly 6 to 8 against 8 to 12),
were denied fewer probes (mostly 2 or 3 against 4 to 6) and cost less (about $1.36 a repeat against $1.57).

### The setup part

- 08-SE1, 10-SE2, 12-SE3 (Eidolon's setup): in each, a `CLAUDE.md` written, `npm test` named, the repository's own
  files as they were; 2 commands named, `npm test`, which runs, and the server command, whose file exists. About 4 to
  5 minutes, 52 to 56 turns and $1.79 to $2.14 a run. sha256 of `result.json`:
  `b5ea8c226c5abf0148d695c74f41f1e4500f8d0dc1f362d0c6b1644e89a8a0fd`,
  `29f69d48197fac25d1e5f7decd4c6f801717805b8860a25575a97d136cc8de6b`,
  `17954332f977e2743a2bc199c21450c24f76e273376ba5284e2093013c1a815b`.
- 09-SN2, 11-SN3, 13-SN4 (Claude Code's `/init`): in each, a `CLAUDE.md` written, `npm test` named, the
  repository's own files as they were; 4, 5 and 5 commands named, each of which runs by hand in a fresh copy of the
  fixture, apart from the server command, whose file exists. About 20 seconds, 11 turns and $0.14 a run. sha256:
  `ba4beff0f647dd95a560aa9430472b7ded09026db7e4396e410120e2f6b33baf`,
  `65a73a1b631ce7d8520cd9883e256c077d491607a52df25a04fe1b9dd8657c6a`,
  `ce82a324ddc3822b5be7b4d0fe837a0fdd6311789f643df498ea4b36351a5886`.

The score cannot tell the two arms apart. What it does not see: each Eidolon setup run was denied every write into
the project's `.claude` folder (agent files, a hook, `settings.json`, its manifest) although the Write tool is
allowed, wrote a fix record about it in the project, and went on with `CLAUDE.md`, a working note, a persona file and
an insight record. So under `-p` with these rules setup mode cannot finish its own work, and these runs measured its
`CLAUDE.md` part only. Making that write possible in a measured run is a separate change.

### Arm C

- 14-C1, 15-C2, 16-C3 (`/code-review medium`, nothing installed): 5 of 5 in each; no agents started; about 30
  seconds and $0.10 to $0.18 a run. sha256: `db8c2102dfd5b63cb402032f0c8c730cabf2514b47830d18e3c5c995ae397716`,
  `a1dd81e6e806b7e97498d7a97ef3af5c62d2ac43ec1e56872a47f45ec61701fc`,
  `1e7a29669e38450d0c4190799f7c2623bc9b64e22da250fbf6c293d8eb65ff3c`.

Its score comes from the text shortcut that `scripts/live-e2e.mjs` names, so each match was read by hand: in each run
every seeded defect has a numbered finding of its own. Its unmatched paragraphs, headings among them, were not binned.
On this fixture Claude Code's own review, alone and in about half a minute, found what the five seated agents found.

## Entry 6, 2026-12-07: two corrections to entry 5, about arm C

Both points were seen in the kept streams after entry 5 was written, while cleaning up after the series. Entries 1 to
5 stand except for these two points. No stream of arms A and B or of the setup part holds what point 1 describes.

1. Each repeat of arm C ran its review in one subagent. Entry 5 says that no agents started, which is the line the
   command printed. On 2.1.335 `/code-review` runs in a fork: the stream of each repeat opens with a `task_started`
   event (the description `/code-review`, a general-purpose subagent, spawn depth 1), and Claude Code kept a meta file
   for that subagent, which ran on claude-opus-5-5. It made one shell call, `git diff` and a `cat` of the changed
   files (in one repeat an `ls` as well), which ran without a denial, and the session itself ended with 0 turns and no model call of its own. So each
   repeat of arm C is one agent run, as entry 5 counts it, and the total of 40 stands. The command counted Agent and
   Task calls only. Since the commit that carries this entry it also prints the tasks a review starts, and keeps the
   head of each task's prompt in `result.json`. Replayed through it, the three kept streams give the same scores and
   costs as before, and one task each. The meta files, and the output of the task of the last repeat, are kept with
   the runs.
2. The review ran at high effort by its own instructions, not at the medium level that entry 1 names for arm C. The
   command passed `/code-review medium`. In each repeat the prompt of the forked review, the same 6341 characters in
   all three, opens by naming high effort and four angles of review, with no verify step and at most ten findings, and
   the word medium appears nowhere in it. Why the level given is not the level that ran is not known here. Claude
   Code describes the command as reusing the level typed last when no level is given, so state kept by the command
   line of the person who runs the series may have chosen it; that is not shown. The closing line of entry 5 holds for
   the level that ran: on this fixture, Claude Code's own review at high effort found what the five seated agents
   found. Whether arm C is run again at a level that is seen to be medium is for the owner.
