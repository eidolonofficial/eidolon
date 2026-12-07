# Moving a project off the Eidolon guard pack

Eidolon 0.3 does not ship the guard pack. This note is for a project whose settings still run the pack's hooks:
every project that Eidolon 0.1.x installed (those versions wired the pack without asking), and every project that
0.2 installed with `--guards`. A project installed by 0.2 without `--guards` has nothing to do.

```yaml
# why: the order matters, because a hook entry outlives the file it runs
hazard:  the pack's hook entries carry "onFailure": "block" (0.1.1 and later). On Claude Code 2.1.295 or newer a hook
         whose file is missing then blocks the call. Replace or delete .claude/skills/eidolon while those entries are
         still in the settings, and every shell, write and agent call in that project is blocked
rule:    take the wiring out first, then upgrade
refusal: the 0.3 installer checks this itself: it installs nothing over a wired project and prints the commands below
who:     a person runs these commands in a terminal at the project root. Claude does not unwire its own guards
```

## 1. Is the project wired?

PowerShell:

```powershell
Select-String -Path .claude\settings.json, .claude\settings.local.json -Pattern 'skills/eidolon/hooks' -ErrorAction SilentlyContinue
Get-Content .eidolon\policy-manifest.json -ErrorAction SilentlyContinue
```

bash or zsh:

```sh
grep -n 'skills/eidolon/hooks' .claude/settings.json .claude/settings.local.json 2>/dev/null
cat .eidolon/policy-manifest.json 2>/dev/null
```

The project is wired when a line names one of `guard-bash.mjs`, `guard-write.mjs`, `guard-dispatch.mjs`,
`post-tool-entry.mjs`, `subagent-start.mjs` or `subagent-stop.mjs`, or when the manifest's `configurations` list is
not empty. A manifest with `"configurations": []` is what a finished unwire leaves behind.

## 2. Take the wiring out

The 0.2.0 installer does this, and it shows a preview before it writes.

A project that 0.2 installed already holds that installer:

```sh
node .claude/skills/eidolon/scripts/install.mjs --project . --unwire
```

Read the preview, then run the same line with `--yes --expect-plan DIGEST`, where `DIGEST` is the plan line the
preview printed.

A project that 0.1.x installed holds an installer with no `--unwire`. Use the published 0.2.0 package, which works for
every project. PowerShell:

```powershell
$env:EIDOLON_UPDATE_CHECK = '0'; npx -y eidolon-hearth@0.2.0 . --unwire
```

bash or zsh:

```sh
EIDOLON_UPDATE_CHECK=0 npx -y eidolon-hearth@0.2.0 . --unwire
```

It shows the plan and writes after you type `yes`. Do not add `--yes`: that skips the reading.

The variable matters. Without it the 0.2.0 picker sees that a newer Hearth exists and asks "Update now?". Typing `yes`
there runs the newer version with the same arguments, and the newer version has no `--unwire`. Pressing Enter at that
question also keeps you on 0.2.0.

What the unwire does:

- It removes the six hook entries and the deny rules that the pack added to `.claude/settings.json` (24 on a fresh
  wiring). A deny rule that was already yours when 0.2 wired the pack stays, and the preview names it. An install wired
  before 0.2 did not record which rules were yours, so there every listed rule goes; the preview says so, and
  `.eidolon/backups/` holds the settings from before.
- It leaves `.eidolon/policy-manifest.json` in place with an empty `configurations` list, and sets
  `.claude/eidolon-manifest.yaml` back to `version: 1`.
- It leaves three settings that 0.1.x wrote: `effortLevel` (xhigh), `maxEffortLevel` (max) and
  `env.CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH` ("1", which turns nested agents off). It cannot tell them from your own
  values. Delete the ones you did not set yourself.
- It edits `.claude/settings.json` only. A pack entry in `.claude/settings.local.json` stays; remove it by hand.

## 3. Check

Run the lines of step 1 again: no pack file is named and the manifest lists nothing. Then open a new Claude Code
session in the project and have it run one shell command. A hook edit in a settings file reaches a running session,
so a restart is not required, but a new session is the clean test.

## 4. Put back the rules you want

The unwire took the pack's deny rules out with the hooks. Force push, a `core.hooksPath` change and `filter-branch`
are no longer denied in that project. If you want them denied, add them as permission rules, which need no hook:
`references/hook-generation.md`, section "A permission rule", has the block to copy, and Eidolon's setup offers the
same rules. Write every rule twice, as `Bash(...)` and as `PowerShell(...)`: a Bash rule does not cover the
PowerShell tool.

For isolation, the pack was never a boundary. Claude Code's sandbox is one, on macOS, Linux and WSL2. It does not
run on native Windows; there, run Claude Code inside WSL2 or a container if you need a boundary, and keep your work
committed so that git can undo what a command did.

## 5. Upgrade

- Plugin: `claude plugin marketplace update hearth`, then `claude plugin update eidolon@hearth`. The plugin does not
  touch a copy inside the project. Once the plugin is the one you use, delete the project copy
  (`.claude/skills/eidolon`), so that only one Eidolon loads. Delete it only after step 2.
- Installer: run the new Hearth in the project and accept the replacement. The old skill is kept under
  `.eidolon/backups/`.

## If the project is already blocked

A project that was upgraded while it was still wired blocks its own shell, write and agent calls. From a terminal
outside Claude Code, do one of these:

- Run the 0.2.0 package as in step 2. The published 0.2.0 package and the `v0.2.0` release zip do not change, so
  this works whatever state the project is in.
- Restore the replaced skill from `.eidolon/backups/<id>/` (the `receipt.json` there names what was replaced), then
  run its own installer as in step 2.
- Edit `.claude/settings.json` by hand: remove the six hook entries whose `args` name `skills/eidolon/hooks/`, remove
  the deny rules that `.eidolon/policy-manifest.json` lists under `deny` except those under `denyBefore`, and set its
  `configurations` to `[]`.

## What the pack did, and what covers it now

| The pack | After 0.3 | Not covered |
|---|---|---|
| Blocked a force push, a hook-skipping commit, a `core.hooksPath` change, `filter-branch` and `filter-repo` | Permission deny rules for the same commands, and branch protection on the remote | A rule matches the command as written: `git -C x push -f` passes a rule for `git push -f` |
| Blocked deleting or overwriting records, `.git`, hooks and settings | git for everything tracked; `Edit(...)` deny rules for the settings files; the sandbox or a container where you run one | Without a sandbox or a container, an untracked file removed by a command is gone |
| Kept `docs/fixes`, `docs/insights` and `docs/decisions` append-only | Review of the diff | Not enforced on each write |
| Kept a worker inside its write roots | The controller checks the diff against the plan's write roots; worktree isolation for a risky worker | A worker can write outside its root until the controller looks |
| Blocked a seated persona's declared anti-behaviors | The persona text, the review lenses and the cold verifier | Not enforced call by call |
| Asked for evidence in a commit message | The done-check of the brief and the verifier | Not enforced at commit time |
| Asked before a dispatch with no done-check or no wave plan | The pipeline executor, which refuses unknown arguments and carries the brief contract | A dispatch made by hand is not asked about |

## How this note was checked

- On 2026-12-07 the v0.1.0, v0.1.3 and v0.2.0 installers were run into temp projects, and the 0.2.0 unwire was run on
  each (for the 0.2.0 project, from its own installed copy). "What the unwire does" is what those runs left on disk;
  the files are the fixtures in `scripts/fixtures/wired/`.
- The `npx` line and the update question were read in Hearth's `scripts/welcome.mjs` and in
  `scripts/check-updates.mjs`. They were not run for this note.
