# Eidolon

Eidolon is a skill for Claude Code. It gets a project ready for Claude, and then it carries real work
through a careful pipeline: a spec you approve, a build split across specialist agents working in
parallel, security and quality review, an independent check, and a commit. It does the work without
asking and stops for you only before it installs something, deploys, seats an identity, or does
something that cannot be undone.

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

1. Install [Claude Code](https://code.claude.com/docs/en/overview) and open it in your project.
2. Install Eidolon. Type these two lines inside Claude Code, one at a time:

   ```
   /plugin marketplace add eidolonofficial/Hearth
   /plugin install eidolon@hearth
   ```

   Or, in a terminal, one line does both (Claude Code 2.1.292 or later):
   `claude plugin install eidolon --marketplace eidolonofficial/Hearth`.
3. Type `/eidolon:eidolon` (or just `/eidolon` when no other command uses that name). Eidolon looks
   around, then shows you its setup plan and waits.
4. Read the plan and answer. Say yes, ask it to change something, or stop. Before it installs any
   extra tool it asks once more, for that tool alone.
5. Ask for work: `/eidolon:eidolon add a dark mode toggle`. You approve the spec; for bigger or riskier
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

If you want more, the full example guard pack in `hooks/` is one command away, and so is taking it
out again; see "The installer" below. Every hook, generated or shipped, is a lexical check on one tool
call: defense in depth, never a sandbox. The known gaps are listed in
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
  skills into your Claude Code skills folder and needs nothing else.
- **npm.** `npx eidolon-hearth` installs the skills for your user; `npx eidolon-hearth .` installs
  them into the current project. Needs Node 22 or newer.
- **git.** `git clone https://github.com/eidolonofficial/eidolon.git ~/.claude/skills/eidolon`. On
  Windows PowerShell write `$HOME` in place of `~`.

Keep one copy. When a skill with the same name sits in your user folder and in a project, the user
copy wins, so an old copy in one place can hide a new one in the other.

## Requirements

- Claude Code. Eidolon supports no other host.
- Node 22 or newer for the installer, the update check, the persona lint and any Node hook. The plugin
  route installs without it, but setup runs a few small Node scripts.
- Git, to see and undo changes.
- Python 3 only for the optional pieces that need it: the hookify plugin and memory capture.

## Troubleshooting

- **`/eidolon` is not found.** Run `/plugin` and check that eidolon is installed and enabled, then try
  `/eidolon:eidolon`. A skill copied by hand appears after a restart of Claude Code.
- **An older version seems to run.** Another copy is winning; see "Keep one copy" above.
- **The update check says it was skipped.** It could not reach GitHub, which is harmless. Set
  `EIDOLON_UPDATE_CHECK=0` to turn it off.
- **`--guards` says the skill already exists.** Your installed copy differs from the bundle. Add
  `--replace`; the old copy is kept under `.eidolon/backups/`.
- **Every command is blocked with `MANAGED POLICY`.** The guard pack is wired but its policy manifest
  is gone. The message names the command a person runs in a terminal to wire it again or remove it.
- **A new rule does not seem to act.** Claude Code reloads hooks when the settings file changes;
  restart the session if it still does not act.

## Uninstall

1. If you wired the guard pack, take it out first:
   `node .claude/skills/eidolon/scripts/install.mjs --project . --unwire`, then apply the plan it prints.
2. Plugin: `/plugin uninstall eidolon@hearth`.
3. A copied or cloned skill: delete `~/.claude/skills/eidolon` (user) or `.claude/skills/eidolon`
   (project).
4. A project install: also delete the lines between `<!-- eidolon:begin -->` and `<!-- eidolon:end -->`
   in `CLAUDE.md`, the lines between `# eidolon:begin` and `# eidolon:end` in `.gitignore`,
   `.claude/eidolon-manifest.yaml`, and the `.eidolon/` folder once you no longer need its backups.

## The installer

```sh
node scripts/install.mjs --project PATH [--guards | --unwire] [--dry-run | --yes --expect-plan DIGEST] [--replace] [--lock FILE] [--work-type standard|infrastructure]
```

It needs Node 22 or newer and previews by default; nothing is written until `--yes`. `--dry-run` asks for that same preview by name and cannot be combined with `--yes`. Preview only is the default for the CLI, and `install()` in the API behaves the same: with `dryRun: false` it needs `expectedPlan`, the digest of a plan you previewed, and refuses without one. `planInstall` and `applyPlan` are the lower-level pair; a wrapper binds the plan object itself.

Unverified: the Node 22 check runs before any syntax that an older Node would reject; settle by running the installer under Node 20.

- `--project PATH` installs the skill for one project. It writes `.claude/skills/eidolon/`, a stub `.claude/eidolon-manifest.yaml`, and one delimited block each in `CLAUDE.md` (`<!-- eidolon:begin -->` to `<!-- eidolon:end -->`) and `.gitignore` (`# eidolon:begin` to `# eidolon:end`). It wires no hooks, adds no permission deny rules and does not touch `.claude/settings.json`. A reinstall replaces each block in place. `--home PATH` installs the skill only.
- `--guards`, with `--project`, also wires the example guard pack: six hook handlers and a deny floor in `.claude/settings.json`, recorded in `.eidolon/policy-manifest.json`. The preview shows the settings change as a diff. A later install without `--guards` leaves that wiring where it is.
- `--unwire`, with `--project`, takes that wiring out of an existing install, with the same preview, digest and backup as an install. It removes the handlers and the deny rules that the policy manifest lists and nothing else: other handlers, their groups, your own deny rules, the skill and the two blocks stay. A floor rule you already had before `--guards` is recorded as yours: it stays, and a note names it. An install wired before 0.2 has no such record, so there a rule of yours that is identical to a listed one goes with the rest; the preview diff shows every line that goes. A handler that points at an Eidolon hook file but is not listed, such as one edited by hand, stays and is named in a note. With no policy manifest it removes the handlers at the six Eidolon hook paths, leaves deny rules alone and says so. When nothing is wired it says so and writes nothing. It cannot be combined with `--guards`, `--home` or `--replace`.
- The installer never writes `env.CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH`, `effortLevel` or `maxEffortLevel`. Versions before 0.2 set all three; `--unwire` cannot tell those values apart from your own, so it leaves them and prints a note.
- The preview ends with `To apply exactly this plan: --yes --expect-plan <digest>`. `--yes` without `--expect-plan` is refused with a message to run the preview first and no digest, and a plan that changed since the preview is refused. An unknown option is refused by name.
- The markers count only as whole lines, so a human line that merely mentions one is left alone. A file with more than one begin line, more than one end line, an end line before the begin line or a begin line with no end line is refused, naming the file. An older undelimited copy of the block is migrated once.
- A source with `.git` installs tracked files only; a tracked file that is missing from the worktree is refused by name. A plain bundle directory, as Hearth ships, is walked. `--guards` also refuses when the bundle lacks one of the six hook files the settings wire, because a wired hook that is not there would fail open.
- `--lock FILE` checks every bundled file's hash and, for a git source, that HEAD is the pinned commit; a pin of 7 or more characters may be abbreviated. A mismatch, an extra file or a missing file is refused. The bytes checked are the bytes installed.
- `--work-type standard|infrastructure` sets the work profile that `--guards` records in `.eidolon/policy-manifest.json` (default `standard`).
- `--replace` is required to overwrite an existing skill that differs from the bundle, and the old one is kept as a backup. A skill that is already installed and identical, file for file, is left as it is and needs no `--replace`, so `--guards` after a default install just works.
- Every changed install leaves `.eidolon/backups/<id>/journal.json` and `receipt.json`, under `--home` too. An identical reinstall changes nothing and leaves no backup.
- Files are staged under `.eidolon/stage`. A stage directory or install lock older than 15 minutes is treated as left by a dead run and swept, with a note printed, except that a lock whose journal is in `recovery-required` is never swept: the install refuses and names that journal.
- It refuses: the home directory or a parent of it as a project, including any alias of them (8.3 short names, `\localhost\C$\` shares, case), compared by file identity rather than spelling; a drive or filesystem root; a skill name that is a Windows reserved device name such as `con` or `com1`; and a `CLAUDE.md` or `.gitignore` that is not valid UTF-8.
- `--guards` and `--unwire` read `.claude/settings.json`, so they also refuse a malformed `permissions.deny`, hook group or `.eidolon/policy-manifest.json` (the message names the file or event). `--guards` refuses a malformed `env` too, and a `.claude/settings.json` or `.claude/settings.local.json` that already sets `disableAllHooks`.
- A hook entry counts as Eidolon's only when its path, normalized, equals one of our six hook paths exactly; a foreign handler with a similar path survives a reinstall.
- It installs no agents; setup copies the ones you choose into `.claude/agents/`, and the plugin provides them as `eidolon:NAME`.

## Proof of life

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
