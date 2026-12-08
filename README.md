# Eidolon

Eidolon is a skill for Claude Code. It gets a project ready for Claude, and then it carries real work
through a careful pipeline: a spec you approve, a build split across specialist agents working in
parallel, security and quality review, an independent check, and a commit.

It works without asking, except at a few fixed stops: its setup plan; a build's spec and final review,
and for high-risk work its plan (see "How a build works"; a small, easy-to-undo change has none of
these); when a build needs more agents than its plan stated; and before it installs a tool, deploys,
sets up your project's own day-to-day agent, or does something that cannot be undone.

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

## Quickstart

**Versions.** This README describes the code in this repository, and [CHANGELOG.md](CHANGELOG.md)
what each release changed. The plugin, the zip, npm and a clone at the newest tag install the
newest release (0.2.0 or later; see [Hearth's README](https://github.com/eidolonofficial/Hearth)).
A project that 0.1.x installed, or that 0.2 installed with `--guards`, still runs the retired guard
pack. Take that wiring out before you update or uninstall:
[docs/migrating-from-the-guard-pack.md](docs/migrating-from-the-guard-pack.md).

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

Eidolon isolates nothing, and no hook does. For a boundary use Claude Code's sandbox, which runs on
macOS, Linux and WSL2 and wraps shell commands. It does not run on native Windows; there, WSL2 or a
container gives you one. Everywhere, permission deny rules hold in every permission mode, and git is
the undo. Setup prints this advice for your platform and changes none of those settings. Every hook,
generated or template, is a lexical check on one tool call: defense in depth, never a sandbox. The
known limits are in [hooks/README.md](hooks/README.md).

Eidolon 0.1 and 0.2 shipped a guard pack that judged shell commands from their text. 0.3 retired it
(decision record `docs/decisions/2026-12-07-v0.3-small-plugin.md`). A project that still runs it has
to take that wiring out before it updates, and the installer refuses until then:
[docs/migrating-from-the-guard-pack.md](docs/migrating-from-the-guard-pack.md).

## How a build works

```
spec (you approve) -> wave plan -> parallel build -> gate -> review lenses -> up to two fix rounds
  -> one table of findings -> cold-context verify -> final review (you) -> commit of record
```

- **Tiers.** Small, easy-to-undo changes run lean with no stops. Standard work stops twice: to approve
  the spec and for a final review. High-risk work (auth, payments, personal data, a public surface, a
  migration) also stops to approve the plan.
- **Agents.** `agents/` holds 16 runnable agent files made from the persona roster in
  `references/personas/`: builders, reviewers, a red and a blue security pair, and a verifier. Each
  has only the tools its role needs.
- **Executor.** [`workflows/eidolon-pipeline.js`](workflows/eidolon-pipeline.js) runs the build, the
  gate, the review lenses and the fix loop on Claude Code's Workflow tool. A standard or high-risk
  build needs that tool (Claude Code 2.1.154 or newer); a small change is dispatched directly.
  Details: [references/build-pipeline.md](references/build-pipeline.md).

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

- Claude Code. Eidolon supports no other host. A standard or high-risk build needs the Workflow tool
  (Claude Code 2.1.154 or newer; `claude --version` shows yours).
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
- **The installer says the project "is still wired to Eidolon hook files".** The project runs the
  guard pack of 0.1 or 0.2, which 0.3 does not ship. Nothing was installed. Take the wiring out first:
  [docs/migrating-from-the-guard-pack.md](docs/migrating-from-the-guard-pack.md).
- **Every command is blocked with `MANAGED POLICY`, or by a hook whose file is missing.** The guard
  pack is still wired, and its policy manifest or its files are gone. The same note, section "If the
  project is already blocked", has the recovery; a person runs it in a terminal outside Claude Code.
- **A new rule does not seem to act.** Claude Code reloads hooks when the settings file changes;
  restart the session if it still does not act.

## Update

- First, in a project that still runs the guard pack: take the wiring out
  ([docs/migrating-from-the-guard-pack.md](docs/migrating-from-the-guard-pack.md)). The installer
  refuses until that is done.
- Plugin: in a terminal, `claude plugin marketplace update hearth`, then
  `claude plugin update eidolon@hearth`; restart Claude Code.
- Zip: run the new zip's starter and answer `replace`; the old copy is backed up.
- npm: `npx eidolon-hearth@latest`, or `npx eidolon-hearth@latest .` for a project.
- git: delete or move the old folder, then run the clone line again with the new tag.

## Uninstall

1. A project that still runs the guard pack (0.1.x wired it without asking; 0.2 wired it with
   `--guards`): take the wiring out before you delete anything, or every command in that project is
   blocked. [docs/migrating-from-the-guard-pack.md](docs/migrating-from-the-guard-pack.md), steps 1
   to 3, has the commands. A 0.1.x install also set `effortLevel`, `maxEffortLevel` and
   `env.CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH` in `.claude/settings.json`, and the unwire leaves them,
   because it cannot tell them from values of your own. Delete those you did not set yourself, and
   delete `.claude/settings.json` if it then holds only `{}`. A project installed by 0.3, or by 0.2
   without `--guards`, has no hooks of Eidolon's to take out.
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

A successful apply prints a short JSON summary: `"changed"` counts the paths it changed (the skill
folder is one) and `"backups"` names the folder that keeps what it replaced. Restart Claude Code
afterwards.

With neither `--project` nor `--home` it plans for `~/.claude/skills` in your home folder;
`--home PATH` treats PATH as the home folder and writes `PATH/.claude/skills/eidolon` and
`PATH/.eidolon/backups`. All the options:

```sh
node scripts/install.mjs [--project PATH | --home PATH] [--dry-run | --yes --expect-plan DIGEST] [--replace] [--lock FILE]
```

`--dry-run` asks for that same preview by name and cannot be combined with `--yes`.

For developers: `install()` in the API behaves the same: with `dryRun: false` it needs `expectedPlan`, the digest of a plan you previewed, and refuses without one. `planInstall` and `applyPlan` are the lower-level pair; a wrapper binds the plan object itself.

Known limit: the installer has not been tested on Node 20. It is meant to stop with a message on a Node older than 22.

- `--project PATH` installs the skill for one project. It writes `.claude/skills/eidolon/`, a stub `.claude/eidolon-manifest.yaml`, and one delimited block each in `CLAUDE.md` (`<!-- eidolon:begin -->` to `<!-- eidolon:end -->`) and `.gitignore` (`# eidolon:begin` to `# eidolon:end`). It wires no hooks, adds no permission deny rules and does not touch `.claude/settings.json`. A reinstall replaces each block in place. `--home PATH` installs the skill only.
- A project that still runs the guard pack of Eidolon 0.1 or 0.2 is refused, with `--home` as with `--project`, and nothing is written. Replacing the skill would remove hook files that `.claude/settings.json` or `.claude/settings.local.json` still runs, and an entry written with `"onFailure": "block"` then blocks every call it matches. The refusal lists what it found and prints the commands of the 0.2.0 installer that take the wiring out; [docs/migrating-from-the-guard-pack.md](docs/migrating-from-the-guard-pack.md) has every step. No option overrides it.
- `--guards`, `--unwire` and `--work-type` were removed in 0.3 with the guard pack. Each is refused by name, and nothing is written; the refusals of `--guards` and `--unwire` print the same commands.
- The installer never writes `.claude/settings.json`, so it never writes `env.CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH`, `effortLevel` or `maxEffortLevel`. Versions before 0.2 set all three, and the 0.2.0 unwire leaves them, because it cannot tell them apart from your own values.
- The preview ends with `To apply exactly this plan: --yes --expect-plan <digest>`. `--yes` without `--expect-plan` is refused with a message to run the preview first and no digest, and a plan that changed since the preview is refused, with a note that the digest may also have been mistyped. An unknown option is refused by name.
- The markers count only as whole lines, so a human line that merely mentions one is left alone. A file with more than one begin line, more than one end line, an end line before the begin line or a begin line with no end line is refused, naming the file. An older undelimited copy of the block is migrated once.
- A source with `.git` installs tracked files only, less any that a `.gitattributes` marks `export-ignore` (`git archive` leaves those out too); a tracked file that is missing from the worktree is refused by name. A plain bundle directory, as Hearth ships, is walked.
- `--lock FILE` checks every bundled file's hash and, for a git source, that HEAD is the pinned commit; a pin of 7 or more characters may be abbreviated. A mismatch, an extra file or a missing file is refused. The bytes checked are the bytes installed.
- `--replace` is required to overwrite an existing skill that differs from the bundle, and the old one is kept as a backup. A skill that is already installed and identical, file for file, is left as it is and needs no `--replace`.
- Every changed install leaves `.eidolon/backups/<id>/journal.json` and `receipt.json`, under `--home` too. An identical reinstall changes nothing and leaves no backup.
- Files are staged under `.eidolon/stage`. A stage directory or install lock older than 15 minutes is treated as left by a dead run and swept, with a note printed, except that a lock whose journal is in `recovery-required` is never swept: the install refuses and names that journal.
- It refuses: a folder given to `--project` or `--home` that does not exist, naming it; the home directory or a parent of it as a project, including any alias of them (8.3 short names, `\localhost\C$\` shares, case), compared by file identity rather than spelling; a drive or filesystem root; a skill name that is a Windows reserved device name such as `con` or `com1`; and a `CLAUDE.md` or `.gitignore` that is not valid UTF-8.
- The wired check runs on every `--project` install of Eidolon. It reads `.claude/settings.json`, `.claude/settings.local.json` and `.eidolon/policy-manifest.json` and writes none of them. A hook entry counts when a word of its command or arguments ends in `.claude/skills/eidolon/hooks/` and a file name that is one of the six guard pack files, or that the new bundle does not ship. A policy manifest counts when its `configurations` list is not empty. A settings file that is not valid JSON counts only when its text names that hooks folder. A hook that points anywhere else, yours or another tool's, is not counted.
- It installs no agents; when Eidolon sets up a project it copies the ones you choose into `.claude/agents/`, and the plugin provides them as `eidolon:NAME`.

## Proof of life

Run these in a clone of this repository (see "The installer"); the suites take a minute or two.
They also pass in an installed copy (a project's `.claude/skills/eidolon`).

```sh
node --test "hooks/*.test.mjs" "scripts/*.test.mjs"   # the suites; exit 0 means none failed
node scripts/selfcheck.mjs                            # ends with "selfcheck: PASS"
node scripts/eidolon-audit.mjs                        # PASS: references resolve, personas pass the rail, wired hooks exist
node scripts/emit-agents.mjs --check                  # PASS: agents/ matches the personas it is made from
```

## Read next

- [`SKILL.md`](SKILL.md): the router, the invariants and every reference by path.
- [`references/glossary.md`](references/glossary.md): every term in plain words.
- [`docs/decisions/2026-12-07-v0.3-small-plugin.md`](docs/decisions/2026-12-07-v0.3-small-plugin.md):
  what 0.3 removed, what it kept, and why.
- [`docs/migrating-from-the-guard-pack.md`](docs/migrating-from-the-guard-pack.md): for a project that
  still runs the guard pack of 0.1 or 0.2.
- [`docs/decisions-index.md`](docs/decisions-index.md): which decision records are in force.
- [`CREDITS.md`](CREDITS.md): the work this builds on.
- The site: [eidolonofficial.github.io](https://eidolonofficial.github.io/).

## Status

Early. Built by Jonah Butterbaugh alongside Claude.

## License

MIT.
