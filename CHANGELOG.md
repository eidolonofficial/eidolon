# Changelog

## v0.3.1 (2026-12-08)

A fix release, after the checks that 0.3.0 left unrun were run. No behavior of the installer or of
a build changes. The record is the section "After the release: the items never run, 2026-12-08" of
`docs/decisions/2026-12-07-v0.3-small-plugin.md`.

Fixed:
- `docs/migrating-from-the-guard-pack.md`, way 3, by hand: the note pointed at a `deny` list at the
  top of `.eidolon/policy-manifest.json`, which does not exist, and set `configurations` to `[]`
  first, which loses the lists. Each entry of `configurations` holds its own `path`, `deny` and
  `denyBefore`: take that entry's `deny` rules, less its `denyBefore` rules, out of the settings file
  at its `path`, and set `configurations` to `[]` only after the last entry;
- `scripts/live-e2e.mjs --claude PATH` runs the program at that path. From the spawn fix of
  2026-12-01 on, in 0.2.0 and 0.3.0, it looked every program up on PATH and refused any path.

Changed:
- `references/current-platform-contract.md`, section "Headless runs": under `claude -p` on Claude
  Code 2.1.335, `Workflow(eidolon-pipeline)` starts only a script saved under that name and refuses a
  call by `scriptPath`, and a Write under `.claude/` is refused whatever the permission rule, so a
  standard or high_risk build in a project install cannot finish there
  (`docs/fixes/FIX-2026-12-08-standard-build-headless.md`);
- `hooks/README.md` says which template hooks were seen in a live session, and which were not.

## v0.3.0 (2026-12-07)

Eidolon becomes a small plugin. The guard pack and its shell parser are retired, and isolation is
left to Claude Code: permission deny rules, git, and the sandbox or a container where the platform
has one. The decision record is `docs/decisions/2026-12-07-v0.3-small-plugin.md`.

Before you update a project that 0.1.x installed, or that 0.2 installed with `--guards`: that
project still runs the pack's hooks, and from 0.1.1 on the pack wrote them with `"onFailure": "block"`. Replace or
delete its skill folder while those entries are in the settings, and Claude Code 2.1.295 or newer
blocks every shell, write and agent call in that project. Take the wiring out first, with the 0.2.0
installer. `docs/migrating-from-the-guard-pack.md` has the commands, and the recovery for a project
that is already blocked. The 0.3 installer checks this itself: it refuses such a project, writes
nothing and prints the commands. A project that 0.2 installed without `--guards` has nothing to do.

Removed:
- the guard pack: the shell parser `hooks/shell-operation.mjs`, the six hook handlers
  (`guard-bash`, `guard-write`, `guard-dispatch`, `post-tool-entry`, `subagent-start`,
  `subagent-stop`), every guard they ran, the deny floor and the policy manifest. That is 24 files
  of `hooks/` and 29 test files;
- the installer options `--guards`, `--unwire` and `--work-type`. Each is refused by name, and the
  refusal of `--guards` and of `--unwire` prints the commands of the 0.2.0 installer that unwire. 0.3
  carries no unwire code: the published 0.2.0 installer is the one that unwires;
- `scripts/hooks-readme-check.mjs`. `hooks/README.md` is written by hand, and the audit checks every
  path it names;
- running a standard or high-risk build by direct dispatch on a host with no Workflow tool. Such a
  build needs the tool (Claude Code 2.1.154 or newer) and stops with a message without it. Trivial
  work is still dispatched directly;
- autopilot mode (`/eidolon loop|goal|routine`), with `references/loop-suite.md` and
  `references/autopilot-guide.md`. Claude Code's own `/loop`, `/goal` and `/schedule` do that work,
  and Eidolon names them and stops there. It has two modes, setup and build;
- `references/engineering-principles.md` and `references/find-skills-reach.md`, and the `skill-scout`
  agent with them. The roster has 16 agent files. Setup names a gap that no generated skill covers
  and installs nothing for it;
- from the references that stay, each rule that another file already states. The cut ledger at the
  end of the decision record lists every file with its size before and after and the reason.

What the pack did, what covers each part now and what nothing covers any more is the table at the
end of `docs/migrating-from-the-guard-pack.md`. In short: no hook checks a tool call unless you chose
a rule for it, and no rule is a boundary.

Changed:
- `scripts/install.mjs` refuses to install Eidolon over a project that is still wired, with
  `--project` and with `--home`: a hook entry in `.claude/settings.json` or
  `.claude/settings.local.json` that runs a retired or missing file of the installed skill, or a
  policy manifest that still lists a configuration. It lists what it found, and no option overrides
  it;
- `references/hook-generation.md` offers the deny rules that the pack used to write (a force push,
  a `core.hooksPath` change, `filter-branch`, `filter-repo`, an edit of the local settings file),
  each for the Bash and the PowerShell tool, and has a section "Isolation" for what setup prints;
- `references/current-platform-contract.md` has a section "Isolation" with what Claude Code's
  documentation said on 2026-12-07: the sandbox runs on macOS, Linux and WSL2 and not on native
  Windows, it wraps shell commands only, and a deny rule blocks in every permission mode;
- `references/current-platform-contract.md` also has a section "Unattended runs": what `/loop`,
  `/goal` and `/schedule` do and what each needs, as the documentation said on 2026-12-07;
- `references/security-policy.md` has the rule that lived only in `find-skills-reach.md`
  (`default_deny`, `skill_or_plugin`): a skill or a plugin from outside is read at one commit, the
  question lists what runs on install there, and the install comes from a checkout of that commit,
  for a plugin through a local-path marketplace of that checkout or not at all;
- `references/glossary.md` loses 17 entries whose terms no longer exist: the terms of the guard
  pack, of autopilot, of the loop suite and of the scout;
- `scripts/eidolon-audit.mjs` checks the paths named by the root guides, `hooks/README.md`, the
  references and the agent files, where it read `SKILL.md` alone, and it also sees a path under
  `workflows/` or `agents/`. It does not read `docs/` or this changelog, and it does not look at a
  path under `docs/`;
- `scripts/live-e2e.mjs` gets two measuring modes beside the proof. `--fixture seeded-defects` has
  the review agents of the installed copy review a change that holds five seeded defects, and prints
  which of them they found. `--setup` runs one setup session on a small repository and prints
  whether a CLAUDE.md was written and whether it names the test command. `--without UNIT` removes
  one unit first (two blocks that every agent file shares, one file of the skill, or Eidolon as a
  whole), so that two runs are the two arms of a comparison. Both modes ran against a signed-in
  `claude` (2.1.335) on 2026-12-07, in the series that
  `docs/insights/INSIGHT-2026-12-07-doctrine-ablation.md` records. A run whose session did not
  start exits 3, NOT RUN, and counts for nothing. So does a run of any mode, the proof included,
  whose temp folder has a `CLAUDE.md`, a `CLAUDE.local.md`, a `.claude/CLAUDE.md` or a
  `.claude/rules` folder above it, which Claude Code would load into every session; on Windows the
  temp folder is under the home folder. Set `TEMP` and `TMP` (`TMPDIR` on Linux and macOS) to a
  folder with none above it. The fixture, `scripts/fixtures/seeded-defects/`, is a small server with five defects
  put there on purpose, two of them security defects. It stays in this repository, and so does
  `scripts/live-e2e.test.mjs`, which reads it: a `.gitattributes` marks both `export-ignore`, so the
  installer leaves them out as `git archive` does, and an installed copy of the command, asked for
  `--fixture seeded-defects` or `--setup`, says to measure from a clone;
- `references/security-policy.md`, `references/antibehavior-catalog.md`, the persona template and
  the conductor persona name the check that catches a miss, where they named a guard.

Kept:
- the setup and build procedures, the wave plan, the brief contract, the consent moments and the
  fix loop of at most two rounds;
- the build executor `workflows/eidolon-pipeline.js` and the agent roster in `agents/`;
- the template hooks (session save and restore, seat surface, the three orient hooks, the
  post-commit memory sync), `hooks/starter-guard.mjs` and `hooks/trusted-exe.mjs`;
- the installer's preview, digest and backup, and its refusals.

## v0.2.0 (2026-12-01)

The guard pack becomes an opt-in example, Eidolon generates a project's own safety rules,
and the build pipeline gets an executor and a runnable agent roster. The decision record is
`docs/decisions/2026-12-01-v0.2-hooks-as-examples-and-swarm-executor.md`; it lists every rule
that was removed or loosened and every rule kept on purpose.

Changed: a project install (`scripts/install.mjs --project`) wires no hooks, adds no
permission rules and never writes `effortLevel`, `maxEffortLevel` or
`CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH`. `--guards` wires the example guard pack as before;
`--unwire` takes that wiring out again with the same preview, digest and backup; `--dry-run`
names the preview; an unknown option is refused by name; an installed skill identical to the
bundle needs no `--replace`.

Added:
- `references/hook-generation.md` and `hooks/starter-guard.mjs`: setup offers a few rules in
  plain words and writes the chosen ones as permission rules, hookify rules or a copy of the
  starter guard (command text or, with `on: 'content'`, the new text of a file edit), each
  fired once before it is reported.
- `workflows/eidolon-pipeline.js`: the build executor, a Workflow script that runs parallel
  build chains, one gate, the review lenses and at most two fix rounds; optional `seats` for
  the gate, the fixer and the checker; a thrown agent error is kept, never fatal.
- `agents/`: 17 runnable agent files generated from `references/personas/` by
  `scripts/emit-agents.mjs` (with `--check`); new personas `security-red`, `security-blue`
  and `verifier`; the lint holds every roster persona to a runnable header.
- `references/glossary.md`, `references/templates/` (spec, wave plan, brief) and
  `docs/decisions-index.md`.

Rewritten: the reference documents for current Claude Code (checked against its
documentation at 2.1.333): one delegation rule, parallel by default, the agent count stated
before launch, human stops only at the edges, findings in one table, no fixed lease, no
model-version premises. `references/current-platform-contract.md` carries a minimum version
per claim.

Fixed (each with a record in `docs/fixes/`):
- the SubagentStop hook kept finished workers running without end; it also counts a JSON
  report, bare or in one code fence, with text in its `evidence` field as evidence;
- the drift guard counted every write in a git worktree as scaffold;
- the update check compared two different version streams;
- the controller-only lock stopped every worker of a main session seated as fable-conductor
  or the Expediter. A `[CONTROLLER-ONLY]` title is a controller-only seat, and the lock now
  stops a worker only when that seat is the worker's own: a worker that inherits the shared
  seat answers to its declared anti-behaviors, and its change to the shared seat file blocks
  whether it comes by Write, Edit or a shell command (a parsed write, a sweep of the whole tree such
  as `git clean`, a git pathspec that can match the file or that the check cannot read whole, or any
  command that names the file and is not a plain read without flags). For a worker under a shared Expediter
  seat this loosens 0.1, which stopped it; the decision record's addendum lists it;
- `--unwire` on an install wired before 0.2 now says that a deny rule of yours identical to a
  pack rule goes too, and its note after a lost manifest no longer claims the rules were yours
  before the pack; `--lock` with `--unwire` is refused, a missing project folder is named, a
  nothing-wired `--unwire --yes` writes nothing and exits 0, and the digest and work-type
  messages say more;
- `scripts/verify-packet.mjs` wrote a packet for `--help` and for a missing spec;
- on Windows `scripts/inspect-git-hooks.mjs --check` passed any post-commit file, though Git for
  Windows runs a hook only when it starts with `#!` or ends in `.exe`; it now judges as Git does, and
  its test runs on Windows instead of being skipped;
- the executor's fix checker kept a run red on a note or a should-fix, and a lens whose text
  said "authored" got the security effort;
- the starter guard's force-push rule reads each simple command and the text inside quotes,
  so it catches `&>` redirections, quoted separators and flags, `--mirror`, and a push behind a
  wrapper, a keyword, a group or a PowerShell block, and no longer blocks a commit message that
  mentions push;
- a commit message span hid a command the shell runs from it (`git commit -m "$(git clean -fdx)"`,
  or a `-m "` inside another string) from every guard that reads a command without its message;
  the message is now found by one scan that reads quotes as bash and PowerShell do, it is dropped
  only when it is one literal argument of a git commit, tag, merge, notes or stash, and a quote
  inside the usual `$(cat <<'EOF' ... EOF)` message no longer ends the span early;
- a fix-now finding that added behavior without a spec change, and an install line that gave
  a terminal-only flag as a slash command.
Also: the model-tier check advises instead of asking, and eight ordinary words left the
sensitive-dispatch list.

Security: a Claude Security scan of this release (claude-security 0.13.1, the whole repository
at medium effort, on 9f44eda) reported 95 findings, 68 medium and 27 low, each one kept by the
scan's verifier panel: 54 in the shell parser (`hooks/shell-operation.mjs`), 12 in the
commit-quality guard, 6 in the write lanes and the rest in the runtime-integrity, persona,
settings, record and hook guards, the installer, the update check, the agent emitter, the
post-commit hook and the find-skills reach. Every finding is fixed with a test that reproduced
it first. The records are `docs/fixes/FIX-2026-12-01-bare-program-spawn.md` and the nine
`docs/fixes/FIX-2026-12-01-scan-*.md` files. In short:
- a hook or script that starts git, tar or another program finds it on PATH, never in the
  project folder, where Windows would look first (`hooks/trusted-exe.mjs`);
- the shell parser reads quoting, substitutions, heredocs, subshells, PowerShell expressions and
  `cd` the way bash and PowerShell do, follows more verbs and tools (package runners, `sed`,
  `xargs`, `rsync`, `robocopy`, `mklink`), and judges an operand at the path the system opens
  (`~`, `cd -`, Windows colon, trailing-dot and device spellings);
- git is read as git reads itself: abbreviated options, aliases and `--config-env`, the work
  tree and git directory options and variables, magic pathspecs, and the options and stored
  settings that make git run a command or write a file;
- where a guard cannot read a command or a path whole, it fails closed: an ask for the
  controller, a block for a worker;
- the write guards see `MultiEdit` and `NotebookEdit`, refuse a write inside `.git` (a hook file
  there is asked about, as before) and a path spelled another way that leads into the project,
  and ask before a settings change to `env`,
  `hooks`, `statusLine`, `apiKeyHelper`, `plugins` or `permissions` other than an added deny
  rule (a worker is blocked);
- the update check keeps its cache in the person's own cache folder
  (`eidolon/update-check.json` under `$XDG_CACHE_HOME` or `~/.cache`), never the shared temp
  folder;
- the skill scout holds web tools only and returns the commit it read, and the controller
  installs exactly that commit.

What this changes for a wired project: `--guards` now wires the write hooks on
`Write|Edit|MultiEdit|NotebookEdit`; an install wired earlier keeps `Write|Edit` until a person
runs `--guards` again. Some commands that passed now ask or block, among them a worker's lone
`git checkout <path>` (use `git checkout -- <path>`), a worker's whole-tree git command with no
lane that would change a protected file, and a package runner (`npm`, `npx`, `make`, `pytest`
and kin) whose arguments name a protected path, since those tools are no longer read as inert.
A commit message is read by the guards, and can block or ask, whenever the shell or git could
run it, which now includes a command holding any character above printable ASCII outside the
message (an accented file name, for example). A worker's `git checkout a b` without `--` blocks,
and so does a command whose quoted text holds brace groups that would expand past 256 words
(an inline JSON array of nine or more two-key objects: write the data to a file instead).
The records list each one.

A closing pass over the review of those fixes closed 38 of its 41 follow-ups, two more in
part (`docs/fixes/FIX-2026-12-02-close-*.md`), and a last fix judges a git command again as bash
expands its brace groups, so `git commit {--no-verify,-m} x` blocks like `--no-verify`.

Frozen: the example guard pack is frozen at 0.2.0 (`docs/decisions/2026-12-02-guard-pack-frozen.md`).
It judges commands from their text, and every review found spellings that slip past that; the
ones still known are listed under "Known gaps" in `hooks/README.md`, and new ones will be listed
there, not fixed. It keeps working for a person who wires it. For isolation, use Claude Code's
sandbox mode or a container, permission deny rules and git; for a project's own rules,
`references/hook-generation.md`.

The README is rewritten for a first-time reader: what to install first and how to check it,
how to open the project in a terminal, what Eidolon installs today against what this
repository describes, where the installer lives and the full apply command, update and
uninstall steps, and where the self-tests run.

Gates: the hooks README check reads the installer's `--guards` plan and lists every test
skip; selfcheck also checks the agent roster and dash-checks the root documents, every
reference, the agents and the workflows; CI runs the gates on three systems.

## v0.1.3 (2026-10-14)

Docs and tests: wording tidied in two decision records and two test fixtures. No hook or
script changed.

## v0.1.2 (2026-10-14)

Tests: the two tests that read this repository's `.gitignore` skip when the file is absent,
so the suite also passes inside a Hearth bundle, which leaves that file out because npm
renames it inside a published package. No hook or script changed.

## v0.1.1 (2026-10-14)

Added: an advisory update check, `scripts/check-updates.mjs`. It compares this copy's
version with the latest Hearth release on GitHub (one request, at most once a day,
nothing sent but a fixed user agent; `EIDOLON_UPDATE_CHECK=0` turns it off) and the
skill runs it at its second step, asking before it runs `npx -y eidolon-hearth@latest
--yes`. The house persona names its root-cause method: `references/problem-solving-frameworks.md`
(5 Whys, Fishbone, Fault Tree, Bow-Tie, Kepner-Tregoe, Pareto and DMAIC, with the
selection matrix adapted from the owner's trust-but-verify skill), Q6 of the Stage 2.5
interview, and a `## Problem solving` section that persona-lint requires on every
`*-primary.md` persona.

Hardened (hook review round 5): script files named on a command line are read one level
deep and judged; interpreter bodies (`node -e`, `python -c`, `pwsh -Command` and the
others) are judged; git aliases are expanded before the commit checks; `cd` is scoped to
its subshell and heredoc bodies are read; PowerShell `-EncodedCommand` bodies are decoded;
a controller `checkout`, `merge` or `pull` that would change hooks, settings or records
asks and lists the paths; hard links onto records (`cp -al`, `ln`, `rsync --link-dest`)
block; `GIT_DIR` and `GIT_CONFIG_VALUE_n` prefixes block unless they name the project's
own `.git`; a PowerShell call operator with a variable target is judged; archive
extraction with a path escape blocks; a worker may write under `.eidolon/scratch/` and
the OS temp dir; a controller write outside the project root to a hook, record or
settings path asks; the installer emits `"onFailure": "block"` on every hook entry
(Claude Code 2.1.295 or newer blocks when a hook file is missing; older hosts fail open,
as hooks/README.md says).

Docs: records and changelog tidied; hooks/README.md "Known gaps" rewritten to what
remains.

## v0.1.0 (2026-10-13)

Re-cut to the product the owner stated on 2026-10-13: Claude Code only.

Removed: the second-host adapter and dual-host text, the vendored ASI-Evolve engine
and evolve mode, the security-attestation and review-receipt ceremonies, the
Sept persona-pipeline CLI (orchestrate, dispatch-plan, task-contract,
persona-selection, skill-router, skill-inventory, persona-registry), the
advisor, conduct, process-doctrine, security-surface and orient-gate hooks.

Added: a native persona pipeline (agents generated from the roster with tools,
model and effort; write lanes per worker; a brief gate; a dispatch log;
SubagentStart and SubagentStop hooks; a wave plan before any swarm; a causal
reasoning rail in every persona), the autopilot guide (loops, goals, routines
with a brain dump and chips interview), the engineering principles reference,
a hooks README drift test, a hardened installer.

Fixed: the PowerShell tool now reaches the shell guards; combined short flags
(`-nm`), `GIT_CONFIG_*` hooksPath, `cd` plus relative paths, redirect and copy
overwrites of records, and path spellings that bypassed the record guards;
PostToolUse wiring for the drift counter; the dispatch matcher is `Agent`.

Docs: SKILL.md is a router; every claim in hooks/README matches the code.
