# Eidolon

Eidolon is a skill for Claude Code. It gets a project ready for Claude, and then it carries real work
through a careful pipeline: a spec you approve, a build split across specialist agents working in
parallel, security and quality review, an independent check, and a commit.

It works without asking, except at a few fixed stops: its setup plan, a standard build's spec and
final review (see "How a build works"), and before it installs a tool, deploys, sets up your project's
own day-to-day agent, or does something that cannot be undone.

New to the words? [references/glossary.md](references/glossary.md) explains every term in plain
language.

## What it does

- **Setup.** Eidolon reads your project, works out its languages and tools, and shows you one plan of
  everything it will write: a `CLAUDE.md`, helper skills and commands, a roster of specialist agents,
  the safety rules you pick, optional memory and MCP wiring. Nothing is written before you say yes.
- **Build.** Ask for a change ("add a CSV export", "fix the login redirect"). Eidolon writes a short
  spec for your approval, plans the work, builds it with agents in parallel, reviews it for security,
  privacy and test coverage, has a fresh agent verify it cold, and commits it with a record of what
  was done and how to undo it.
- **Autopilot.** For something that should keep running on its own (a loop, a goal, a scheduled
  routine), Eidolon asks a few questions and writes the exact setup for you to approve.

## Quickstart

**Versions.** This README describes the code in this repository, and [CHANGELOG.md](CHANGELOG.md)
what each release changed. The plugin, the zip, npm and a clone at the newest tag install the
newest release (0.2.0 or later; see [Hearth's README](https://github.com/eidolonofficial/Hearth)).
A project install made with 0.1.3 or earlier wired hooks; "Uninstall" below says how to take them out.

1. Install [Claude Code](https://code.claude.com/docs/en/overview), Node 22 or newer
   ([nodejs.org](https://nodejs.org); the first run needs it) and [Git](https://git-scm.com). In a
   terminal, `node --version` should print v22 or higher and `git --version` a version number.
2. Open a terminal (PowerShell on Windows, Terminal on a Mac), type `cd`, a space and your project
   folder's path (in quotes if it has spaces), then press Enter. If `git status` says
   "not a git repository", run `git init`. Type `claude` to start Claude Code.
3. Inside Claude Code, type these two lines one at a time (the first adds Hearth, Eidolon's plugin
   marketplace):

   ```
   /plugin marketplace add eidolonofficial/Hearth
   /plugin install eidolon@hearth
   ```

   Or, in a terminal outside Claude Code, one line does both (Claude Code 2.1.292 or later;
   `claude --version` shows yours, `claude update` updates it):
   `claude plugin install eidolon --marketplace eidolonofficial/Hearth`, then start `claude` in the
   project folder. To check, type `/plugin` inside Claude Code: eidolon should be listed.
4. Type `/eidolon:eidolon` (or just `/eidolon` when no other command uses that name). If Claude Code
   does not know it, restart it: type `/exit`, then `claude` again in the same folder. Eidolon looks
   around, then shows you its setup plan and waits. The other skill,
   `/eidolon:setup`, is a separate helper that asks a few questions at the start of a session and
   keeps notes for you.
5. Read the plan and answer. Say yes, ask it to change something, or stop. Before it installs any
   extra tool it asks once more, for that tool alone. Claude Code's own permission prompts, to run a
   command or write a file, are separate from your yes to the plan.
6. Ask for work: `/eidolon:eidolon add a dark mode toggle`. You approve the spec; for bigger or riskier
   work you also approve the plan and see how many agents it will start. At the end you get the
   change, the review findings in one table, the verdict, and how to undo it.

Everything Eidolon writes is either in git or kept under `.eidolon/backups/`, so you can always go back.

## Safety rules: yours, not ours

Eidolon wires no hooks on its own. During setup it offers a few rules in plain words, built from what
it found in your project (for example: never force-push, ask before publishing a package, keep
Claude's file tools out of `.env`). It writes the ones you pick in the lightest form that works: a
permission rule in `.claude/settings.json`, a rule file for the hookify plugin, or a copy of a small
Node hook. It fires each rule once with a test call to prove it works before it tells you it is
there. The procedure is in [references/hook-generation.md](references/hook-generation.md).

For isolation, use Claude Code's sandbox mode (or a container), permission deny rules and git as the
undo. The full example guard pack in `hooks/` is frozen at 0.2.0: it still works, it gets no new
checks, and its known gaps are listed (decision record `docs/decisions/2026-12-02-guard-pack-frozen.md`).
If you want it anyway, it is one installer command away, and so is taking it out again. It needs Eidolon 0.2 or later and a project install: `--project PATH --guards`
from the Eidolon folder (see "The installer"), or `npx eidolon-hearth . --guards` in the project
folder. Either puts a copy of the skill at `.claude/skills/eidolon`; next to the plugin, `/eidolon`
reaches that copy and `/eidolon:eidolon` the plugin. Every hook, generated or shipped, is a lexical
check on one tool call: defense in depth, never a sandbox. The known gaps are listed in
[hooks/README.md](hooks/README.md).

## How a build works

```
spec (you approve) -> wave plan -> parallel build -> gate -> review lenses -> up to two fix rounds
  -> one table of findings -> cold-context verify -> final review (you) -> commit of record
```

- **Tiers.** Small, easy-to-undo changes run lean with no stops. Standard work stops twice: to approve
  the spec and for a final review. High-risk work (auth, payments, personal data, a public surface, a
  migration) also stops to approve the plan.
- **Agents.** `agents/` holds 17 runnable agent files made from the persona roster in
  `references/personas/`: builders, reviewers, a red and a blue security pair, and a verifier. Each
  has only the tools its role needs.
- **Executor.** [`workflows/eidolon-pipeline.js`](workflows/eidolon-pipeline.js) runs the build, the
  gate, the review lenses and the fix loop where Claude Code has the Workflow tool; elsewhere the
  same stages run by direct dispatch. Details: [references/build-pipeline.md](references/build-pipeline.md).

## Other ways to install

- **The zip.** Download the latest Hearth release from
  [github.com/eidolonofficial/Hearth/releases](https://github.com/eidolonofficial/Hearth/releases),
  unzip it and double-click `Start Here.cmd` (Windows) or `macos/Welcome.command` (Mac). It copies the
  skills into your Claude Code skills folder and needs nothing else to do that; Eidolon itself then
  needs Node and Git (see Requirements). Then type `/eidolon` (or `/setup`) in Claude Code.
- **npm.** `npx eidolon-hearth` installs the skills for your user; `npx eidolon-hearth .` installs
  them into the current project. Needs Node 22 or newer.
- **git.** `git clone --depth 1 --branch vX.Y.Z https://github.com/eidolonofficial/eidolon.git ~/.claude/skills/eidolon`,
  where `vX.Y.Z` is the newest tag on the
  [releases page](https://github.com/eidolonofficial/eidolon/releases). On Windows PowerShell write
  `$HOME` in place of `~`.

After any of these, restart Claude Code (`/exit`, then `claude`) so it finds the new skills.

Keep one copy where you can. When a skill with the same name sits in your user folder and in a
project, the user copy wins, so an old copy in one place can hide a new one in the other.

## Requirements

- Claude Code. Eidolon supports no other host.
- Node 22 or newer for the installer, the update check, the small scripts Eidolon runs while it sets
  up a project, and any Node hook (`node --version` shows yours).
- Git, to see and undo changes.
- Python 3 only for the optional hookify plugin and memory capture.

## Troubleshooting

- **`/eidolon` is not found.** Run `/plugin` and check that eidolon is installed and enabled, then try
  `/eidolon:eidolon`. Still missing? Restart Claude Code (Quickstart step 4).
- **An older version seems to run.** Another copy is winning; see "Keep one copy" above.
- **"Update check skipped".** GitHub did not answer, `EIDOLON_UPDATE_CHECK=0` is set, or the
  installed version is unknown; all harmless. To turn the check off, put
  `"env": {"EIDOLON_UPDATE_CHECK": "0"}` in `.claude/settings.json`, or before you start `claude` run
  `$env:EIDOLON_UPDATE_CHECK = "0"` (PowerShell), `set EIDOLON_UPDATE_CHECK=0` (Command Prompt) or
  `export EIDOLON_UPDATE_CHECK=0` (bash).
- **"Skill already exists; review it and use --replace to back it up before replacement".**
  Eidolon's installer says this for any install when the installed copy differs from the one you are
  installing. Add `--replace`; the old copy is kept under `.eidolon/backups/`. The zip and npx routes
  ask you to type `replace` instead.
- **Every command is blocked with `MANAGED POLICY`.** The guard pack is wired but its policy manifest
  is gone. The message names the command a person runs in a terminal to wire it again or remove it.
- **A new rule does not seem to act.** Claude Code reloads hooks when the settings file changes;
  restart the session if it still does not act.

## Update

- Plugin: in a terminal, `claude plugin marketplace update hearth`, then
  `claude plugin update eidolon@hearth`; restart Claude Code.
- Zip: run the new zip's starter and answer `replace`; the old copy is backed up.
- npm: `npx eidolon-hearth@latest`, or `npx eidolon-hearth@latest .` for a project.
- git: delete or move the old folder, then run the clone line again with the new tag.

## Uninstall

1. A project install: take wired hooks out before you delete anything. In the project folder run
   `node .claude/skills/eidolon/scripts/install.mjs --project . --unwire`, then again with the
   `--yes --expect-plan <digest>` it prints. A 0.1.3 project install wired hooks, but its installer
   answers "Unknown option" to `--unwire`: run `node scripts/install.mjs --project PATH --unwire` from
   the Eidolon folder instead (see "The installer"). A 0.1.x install also set `effortLevel`,
   `maxEffortLevel` and `env.CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH` in `.claude/settings.json`;
   `--unwire` leaves them, with a note, because it cannot tell them from values of your own. Delete
   those you did not set yourself, and delete `.claude/settings.json` if it then holds only `{}`.
2. Plugin: in a terminal, `claude plugin uninstall eidolon@hearth`, then
   `claude plugin marketplace remove hearth`.
3. A copied or cloned skill: delete `~/.claude/skills/eidolon` (user) or `.claude/skills/eidolon`
   (project), and `setup` beside it (`.claude/skills/setup`) if the zip or npm put it there.
4. A project install: then delete `.claude/eidolon-manifest.yaml`. In `CLAUDE.md` delete the lines
   from `<!-- eidolon:begin -->` to `<!-- eidolon:end -->`, and in `.gitignore` those from
   `# eidolon:begin` to `# eidolon:end`, marker lines included. Delete either file if that leaves it
   empty, and a `.claude/skills` folder left empty.
5. Backups: once you no longer need them, delete `.eidolon/` and `.claude/skills/.hearth-backups` in
   the project or your home folder (`PATH/.eidolon` after a `--home PATH` install).

## The installer

The installer is `scripts/install.mjs` in the Eidolon folder (a clone of this repository), or
`.claude/skills/eidolon/scripts/install.mjs` in a project that already has Eidolon. To make the clone,
run `git clone https://github.com/eidolonofficial/eidolon.git` in a folder outside your project, then
`cd eidolon`. It needs Node 22 or newer. Its first run is a preview that writes nothing; the last line
gives the digest, a 64-character code. To apply, run the same command again with `--yes --expect-plan`
and that digest. From the Eidolon folder, with PATH your project folder:

```sh
node scripts/install.mjs --project PATH                              # preview; nothing is written
node scripts/install.mjs --project PATH --yes --expect-plan DIGEST   # apply exactly that plan
```

Add `--guards` to both lines to wire the example guard pack, or `--unwire` to take it out. A
successful apply prints a short JSON summary: `"changed"` counts the paths it changed (the skill
folder is one) and `"backups"` names the folder that keeps what it replaced. Restart Claude Code
afterwards.

With neither `--project` nor `--home` it plans for `~/.claude/skills` in your home folder;
`--home PATH` treats PATH as the home folder and writes `PATH/.claude/skills/eidolon` and
`PATH/.eidolon/backups`. All the options:

```sh
node scripts/install.mjs [--project PATH [--guards | --unwire] | --home PATH] [--dry-run | --yes --expect-plan DIGEST] [--replace] [--lock FILE] [--work-type standard|infrastructure]
```

`--dry-run` asks for that same preview by name and cannot be combined with `--yes`.

For developers: `install()` in the API behaves the same: with `dryRun: false` it needs `expectedPlan`, the digest of a plan you previewed, and refuses without one. `planInstall` and `applyPlan` are the lower-level pair; a wrapper binds the plan object itself.

Known limit: the installer has not been tested on Node 20. It is meant to stop with a message on a Node older than 22.

- `--project PATH` installs the skill for one project. It writes `.claude/skills/eidolon/`, a stub `.claude/eidolon-manifest.yaml`, and one delimited block each in `CLAUDE.md` (`<!-- eidolon:begin -->` to `<!-- eidolon:end -->`) and `.gitignore` (`# eidolon:begin` to `# eidolon:end`). It wires no hooks, adds no permission deny rules and does not touch `.claude/settings.json`. A reinstall replaces each block in place. `--home PATH` installs the skill only.
- `--guards`, with `--project`, also wires the example guard pack: six hook handlers and a deny floor in `.claude/settings.json`, recorded in `.eidolon/policy-manifest.json`. The preview shows the settings change as a diff. A later install without `--guards` leaves that wiring where it is.
- `--unwire`, with `--project`, takes that wiring out of an existing install, with the same preview, digest and backup as an install. It removes the handlers and the deny rules that the policy manifest lists and nothing else: other handlers, their groups, your own deny rules, the skill and the two blocks stay. A floor rule that is already in `.claude/settings.json` when `--guards` runs, and that no earlier wiring recorded as the pack's, is recorded as yours: it stays, and a note names it. After a lost policy manifest and a fresh `--guards`, that is the whole floor. An install wired before 0.2 has no such record, so there a rule of yours that is identical to a listed one goes with the rest, and the preview prints a note that says so; the preview diff shows every line that goes. A handler that points at an Eidolon hook file but is not listed, such as one edited by hand, stays and is named in a note. With no policy manifest it removes the handlers at the six Eidolon hook paths, leaves deny rules alone and says so. When nothing is wired it says so and writes nothing. It cannot be combined with `--guards`, `--home`, `--replace` or `--lock`.
- The installer never writes `env.CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH`, `effortLevel` or `maxEffortLevel`. Versions before 0.2 set all three; `--unwire` cannot tell those values apart from your own, so it leaves them and prints a note.
- The preview ends with `To apply exactly this plan: --yes --expect-plan <digest>`. `--yes` without `--expect-plan` is refused with a message to run the preview first and no digest, and a plan that changed since the preview is refused, with a note that the digest may also have been mistyped. An `--unwire` that finds nothing wired applies nothing, so `--yes --expect-plan` with any digest says so, writes nothing and exits 0. An unknown option is refused by name.
- The markers count only as whole lines, so a human line that merely mentions one is left alone. A file with more than one begin line, more than one end line, an end line before the begin line or a begin line with no end line is refused, naming the file. An older undelimited copy of the block is migrated once.
- A source with `.git` installs tracked files only; a tracked file that is missing from the worktree is refused by name. A plain bundle directory, as Hearth ships, is walked. `--guards` also refuses when the bundle lacks one of the six hook files the settings wire, because a wired hook that is not there would fail open.
- `--lock FILE` checks every bundled file's hash and, for a git source, that HEAD is the pinned commit; a pin of 7 or more characters may be abbreviated. A mismatch, an extra file or a missing file is refused. The bytes checked are the bytes installed.
- `--work-type standard|infrastructure` sets the work profile that `--guards` records in `.eidolon/policy-manifest.json` (default `standard`). Any other value is refused, naming the value and the two valid ones.
- `--replace` is required to overwrite an existing skill that differs from the bundle, and the old one is kept as a backup. A skill that is already installed and identical, file for file, is left as it is and needs no `--replace`, so `--guards` after a default install just works.
- Every changed install leaves `.eidolon/backups/<id>/journal.json` and `receipt.json`, under `--home` too. An identical reinstall changes nothing and leaves no backup.
- Files are staged under `.eidolon/stage`. A stage directory or install lock older than 15 minutes is treated as left by a dead run and swept, with a note printed, except that a lock whose journal is in `recovery-required` is never swept: the install refuses and names that journal.
- It refuses: a folder given to `--project` or `--home` that does not exist, naming it; the home directory or a parent of it as a project, including any alias of them (8.3 short names, `\localhost\C$\` shares, case), compared by file identity rather than spelling; a drive or filesystem root; a skill name that is a Windows reserved device name such as `con` or `com1`; and a `CLAUDE.md` or `.gitignore` that is not valid UTF-8.
- `--guards` and `--unwire` read `.claude/settings.json`, so they also refuse a malformed `permissions.deny`, hook group or `.eidolon/policy-manifest.json` (the message names the file or event). `--guards` refuses a malformed `env` too, and a `.claude/settings.json` or `.claude/settings.local.json` that already sets `disableAllHooks`.
- A hook entry counts as Eidolon's only when its path, normalized, equals one of our six hook paths exactly; a foreign handler with a similar path survives a reinstall.
- It installs no agents; when Eidolon sets up a project it copies the ones you choose into `.claude/agents/`, and the plugin provides them as `eidolon:NAME`.

## Proof of life

Run these in a clone of this repository (see "The installer"); the suites take a few minutes.
In an installed copy (a project's `.claude/skills/eidolon`) over a hundred tests fail with
`MANAGED POLICY`: the hooks under test find that project and its missing policy manifest.

```sh
node --test "hooks/*.test.mjs" "scripts/*.test.mjs"   # the suites; exit 0 means none failed
node scripts/selfcheck.mjs                            # ends with "selfcheck: PASS"
node scripts/eidolon-audit.mjs                        # PASS: references resolve, personas pass the rail, wired hooks exist
node scripts/hooks-readme-check.mjs                   # PASS: wiring, evaluator order, hook rows and skips match the code
node scripts/emit-agents.mjs --check                  # PASS: agents/ matches the personas it is made from
```

## Read next

- [`SKILL.md`](SKILL.md): the router, the invariants and every reference by path.
- [`references/glossary.md`](references/glossary.md): every term in plain words.
- [`docs/decisions/2026-12-01-v0.2-hooks-as-examples-and-swarm-executor.md`](docs/decisions/2026-12-01-v0.2-hooks-as-examples-and-swarm-executor.md):
  what 0.2 changed, what it kept, and why.
- [`docs/decisions-index.md`](docs/decisions-index.md): which decision records are in force.
- [`CREDITS.md`](CREDITS.md): the work this builds on.
- The site: [eidolonofficial.github.io](https://eidolonofficial.github.io/).

## Status

Early. Built by Jonah Butterbaugh alongside Claude.

## License

MIT.
