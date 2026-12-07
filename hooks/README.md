# Eidolon example guard pack (opt-in, frozen at 0.2.0)

**Status: frozen at 0.2.0, no longer extended.** The pack judges shell commands from their text, and every review of it
found spellings that slip past that reading: a security scan on 2026-12-01 found 95 (all fixed), and the spellings still
known to pass are listed under "Known gaps" below. New gaps are listed there, not fixed
(docs/decisions/2026-12-02-guard-pack-frozen.md). The pack keeps working for a person who wires it. For isolation, use
Claude Code's sandbox mode or a container, permission deny rules in `.claude/settings.json`, and git as the undo; for a
project's own few rules, see references/hook-generation.md (a permission rule, a hookify rule, or a copy of
`starter-guard.mjs`).

This folder is an example guard pack for Claude Code. Nothing here is wired by default. A project
install (`node scripts/install.mjs --project PATH`) copies these files with the skill and stops
there: no hook entry, no permission deny rule, no change to `.claude/settings.json`. This repository
wires none of them for its own sessions either. A person who wants the pack asks for it.

```yaml
# why: the pack is strict and it costs time on every tool call, so a person opts in knowing the price
wire:    node scripts/install.mjs --project PATH --guards   (a preview; the line it prints applies exactly that plan)
unwire:  node scripts/install.mjs --project PATH --unwire   (the same preview, digest and backup; it removes what the
         policy manifest lists and nothing else)
who:     a person runs both. The agent does not wire the pack and does not unwire its own guards
costs:
  time:     one Node process starts for each matched call: every shell call, every Write, Edit, MultiEdit or
            NotebookEdit (one before, one after), every Agent or Task dispatch, every worker start and stop. Measured on 2026-12-01 on Windows 11
            with Node 24, each of the six hooks started directly as the tests start it, 15 runs each: a median of
            100 to 140 ms per process in one pass and 150 to 260 ms in another on the same machine. The decision
            record that made the pack opt-in puts the cost under a host at about half a second per tool call
  strict:   it blocks and asks by its own rules, listed below. An ask stops a run when nobody is there to answer
  settings: six hook handlers and 24 permission deny rules go into .claude/settings.json, and
            .eidolon/policy-manifest.json records them
  lock_in:  once wired, the pack guards its own wiring. A settings write that drops one of its handlers or deny
            rules is blocked, and when a handler, a deny rule or the policy manifest is missing every shell, write
            and dispatch call is blocked until a person repairs the install or runs --unwire
smaller: for a few rules of a project's own in place of the whole pack, see references/hook-generation.md
         (a permission rule, a hookify rule, or a copy of starter-guard.mjs)
```

The hooks are defense in depth. They are lexical checks on Claude Code tool calls plus a
permission deny floor. They are not an operating-system sandbox, and the list of things they
cannot see is in "Known gaps" below. Each verdict has one of three tiers: block (exit 2, the call
does not run), ask (the human approves or declines, the consent tier) or advise (the call runs and
a note rides along as context).

Until 0.2.0 this file was checked against the code by `scripts/hooks-readme-check.mjs`. That check is
retired with the pack it described (docs/decisions/2026-12-07-v0.3-small-plugin.md), and 0.3 removes the
pack itself; this file then describes the template hooks only.

Shared modules: `lib.mjs`, `operation.mjs`, `shell-operation.mjs`, `confined-path.mjs`, `suite-evaluators.mjs`, `dispatch-evaluators.mjs`, `lanes.mjs`, `policy-manifest.mjs`, `trusted-exe.mjs` (every program a hook or script starts, such as git or tar, is found on PATH, never in the project folder).

## Wiring

What `--guards` writes into `.claude/settings.json`, read from the installer's plan (`planInstall`
in `scripts/install.mjs` with `wireHooks: true`). There are six entries. Each runs `node` on a hook
file inside the installed skill, with a 20 second timeout and `"onFailure": "block"`. Each passes
`--project ${CLAUDE_PROJECT_DIR}` after the script path, which pins the policy root to the project
instead of the event's working directory. The exec form (`command` plus `args`) substitutes
`${CLAUDE_PROJECT_DIR}` into each argument. This repository's own `.claude/settings.json` holds
permission deny rules and no hook entry.

| Event | Matcher | File | Project arg |
|---|---|---|---|
| PreToolUse | Bash\|PowerShell | .claude/skills/eidolon/hooks/guard-bash.mjs | --project ${CLAUDE_PROJECT_DIR} |
| PreToolUse | Write\|Edit\|MultiEdit\|NotebookEdit | .claude/skills/eidolon/hooks/guard-write.mjs | --project ${CLAUDE_PROJECT_DIR} |
| PreToolUse | Agent\|Task | .claude/skills/eidolon/hooks/guard-dispatch.mjs | --project ${CLAUDE_PROJECT_DIR} |
| PostToolUse | Write\|Edit\|MultiEdit\|NotebookEdit | .claude/skills/eidolon/hooks/post-tool-entry.mjs | --project ${CLAUDE_PROJECT_DIR} |
| SubagentStart | (empty) | .claude/skills/eidolon/hooks/subagent-start.mjs | --project ${CLAUDE_PROJECT_DIR} |
| SubagentStop | (empty) | .claude/skills/eidolon/hooks/subagent-stop.mjs | --project ${CLAUDE_PROJECT_DIR} |

One entry, as `--guards` writes it:

```json
{
  "matcher": "Bash|PowerShell",
  "hooks": [{
    "type": "command",
    "command": "node",
    "args": ["${CLAUDE_PROJECT_DIR}/.claude/skills/eidolon/hooks/guard-bash.mjs", "--project", "${CLAUDE_PROJECT_DIR}"],
    "timeout": 20,
    "onFailure": "block"
  }]
}
```

The same plan writes the deny floor (see "The two-layer floor") and `.eidolon/policy-manifest.json`,
which lists the six handlers and the floor. Under the key `denyBefore`, which a 0.2 `--guards`
writes (an empty list when there are none; over a manifest written before 0.2 an empty list is left
out, so the install stays marked as wired before 0.2), it also names the floor rules that were already
in the settings when the pack was last wired; each is one of the listed deny rules, and a manifest whose
`denyBefore` holds anything else is invalid. `--unwire` removes what that manifest lists
and leaves the `denyBefore` rules. An install made before 0.2 was wired without being asked and keeps
its wiring until a person runs `--unwire`.

One process runs per matcher. Each dispatcher passes the payload through an ordered list of pure
evaluators (`runSuite` in `lib.mjs`). Precedence: the first block halts the call at once, so the
listed order decides which guard speaks first; otherwise every ask is joined into one ask to the
human; otherwise the advisories ride along together. Each guard file also has a standalone entry
point, so a per-guard test runs the exact file. `drift-guard.mjs` keeps a counter, so it is wired
through the dispatcher or standalone, never both. A shell tool call reaches the Bash suite whether the
host names the tool Bash or PowerShell; the evaluators see a normalized `Bash` call with a shell language.

## Evaluators

In the exact order the code runs them. Verdict tiers are as implemented. "What asks" and "What blocks"
below collect the shell cases by tier.

### Bash and PowerShell evaluators

Run by `hooks/guard-bash.mjs`, order from `bashEvaluators` in `suite-evaluators.mjs`.

| # | Evaluator | File | Checks | Verdict |
|---|---|---|---|---|
| 1 | `evalManagedState` | policy-manifest.mjs | When `.eidolon/policy-manifest.json` exists, reads `.claude/settings.json` and refuses the call if `disableAllHooks` is true, a managed hook handler (its event, its matcher and the whole handler entry: type, command, args, timeout, onFailure) or a managed deny rule is missing, or the manifest or settings are unreadable or invalid. A hook that runs from an installed skill (`.claude/skills/eidolon/hooks/`) and finds no policy manifest blocks too, and that message alone names the recovery, a step for a person in a terminal at the project root: `node .claude/skills/eidolon/scripts/install.mjs --project . --guards` wires the pack again (with `--replace` when the installer says the skill already exists), and the same command with `--unwire` in place of `--guards` removes the wiring. A checkout that runs these hooks from `hooks/` with no manifest is not judged. | block |
| 2 | `evalRuntimeIntegrity` | runtime-integrity-guard.mjs | Blocks a shell operation that changes an authority path (`.git`, a settings file anywhere, `.claude/eidolon-manifest.yaml`, `.eidolon/policy-manifest.json`, `.eidolon/sessions/`, `.claude/skills/eidolon/`); only an operand the command writes, appends to, deletes, re-permissions or links counts, so a read-only source (`cp .claude/settings.json /tmp/x`) passes. Blocks a shell write, append, truncate or delete aimed at a file that has more than one hard link, as it does for Write and Edit. A shell `-c`, `eval` or `iex` body that names nothing protected, holds no variable and nests no other body is parsed one level and judged like top-level commands. Asks for a mutation the parser cannot place (including an extraction, `find -exec` of an unknown verb and `xargs -a` of a mutating verb), a string run as code (`iex`, an encoded PowerShell command, a pipe into a shell), an interpreter body, `eval`, heredoc or substitution that names git, a protected path, `hooks` or `.claude`, a shell body that nests another body or cannot be parsed, `Start-Process` of a shell, and a command it cannot parse; a command it cannot parse whose raw text matches a block net blocks instead. See "What asks". Any other internal error blocks. It also reads what a command runs. A script file under the project root (`node x.js`, `python x.py`, `sh run.sh`, `bash run.sh`, `./run.sh`, `pwsh -File x.ps1`, `npm run <name>` when package.json names the script) is read (text, under 512 KB) and a shell script is parsed line by line with `cd` tracked, while a node, python or PowerShell script gets a lexical scan for mutation calls next to a protected name or parent literal (docs, hooks, .claude, .eidolon, .git, DECISIONS.md, the policy manifest) or next to a git command with a bypass flag; the verdicts are the ones a command naming that path gets (a record or authority path blocks, a hook asks the controller and blocks a worker, a git bypass blocks). The same scan reads the inline body of node -e, deno eval, python -c, ruby -e, perl -e, php -r and pwsh -Command, a heredoc fed to an interpreter, and a PowerShell `-EncodedCommand` body once decoded. A script that cannot be read or is over 512 KB asks. A subshell, `$( )` or backtick body gives its `cd` back when it closes, and a heredoc fed to a shell is parsed like a `-c` body. A local archive is listed before an extraction (zip central directory in node, `tar -tf` with a 10 second timeout; 7z and cpio ask) and blocks on an absolute entry, a `..` entry or an entry that lands on a protected path; a listing that fails asks. A PowerShell call-operator target held in a variable is resolved from a literal assignment in the same command, else it asks. A `git` alias from `.git/config` or the user's global config is expanded and judged as the expanded command; a shell alias asks, naming the alias. | block, ask |
| 3 | `evalLane` | lanes.mjs | A worker's redirect or write, append, delete or link outside its `write` roots in `.claude/agent-scopes.json`, a write outside the project root, a path-shaped string literal or a trailing path-like argv operand of an interpreter inline body outside the lane, or a whole-tree git rewrite (`reset --hard`, `--merge` or `--keep` or any abbreviation of them, `checkout <rev>`, `checkout <rev> --` with nothing after it, a lone `checkout` operand with no `--`, `switch`, `merge`, `pull`, `rebase`, `am`, `cherry-pick`, `revert`, `stash`, `read-tree`, `checkout-index`, `bisect` other than `log`, `view`, `visualize`, `terms` and `help`, `sparse-checkout` other than `list` and `check-rules`, `submodule` other than `status`, `summary` or no verb, a checkout operand before `--` (it may name a revision wherever git reads it, so a worker restores files after `--`), and a git subcommand word holding `{`, which bash expands first). git is also read from the command's brace readings, the ones the seat net judges, and a reading that cannot be made blocks; a brace group in an argument of reset, checkout, stash, bisect, sparse-checkout or submodule is unknown and blocks. A worker may write scratch files under the OS temp directory, the literal `/tmp/` prefix, `$TMPDIR`, `$TEMP` and `$TMP`, but every scratch root that contains the project root is dropped, and the variable forms are dropped whenever the project sits inside the OS temp directory or `/tmp`. A worker's mutating verb whose operand is a glob or holds an unexpanded variable blocks unless the operand's literal prefix resolves inside its lane. A worker's script is judged by the literal targets of its mutation calls (outside the lane blocks, so an `npm run build` that writes `dist/` blocks a worker whose lane lacks `dist/`), an inline interpreter body that changes a file with no path literal blocks with the advice to use the Write tool, and a worker's script outside the project root asks (the controller's is not read). Every project gives a worker two scratch roots that are always allowed, `.eidolon/scratch/` and `<temp>/eidolon-scratch-<12 hex of the root's sha256>/`. See "Write lanes". | block, ask |
| 4 | `evalVerification` | verification-guard.mjs | A `git commit` whose message claims a visual or runtime result works ("looks good", "renders correctly", "works in the browser") and names no evidence (a screenshot, an image path, `evidence:`, `verified via`, `signal:`, `proof:`). | block |
| 5 | `evalCommitQuality` | commit-quality-guard.mjs | Reads the parsed argv of each git invocation; a long option counts by its whole name or any prefix of it, and a short cluster is walked up to the first option that takes a value. Blocks a hook skip (`--no-verify` by any prefix, `-n` in a short cluster of commit or am) on commit, push, merge, pull, am, rebase or cherry-pick; a force push (`--force`, `--force-if-includes`, `-f`, a `+` refspec; `--force-with-lease` alone passes); `git send-pack` and `git http-push`; a mirror push or `remote.*.mirror` or `remote.*.push` config, and at push time a stored `remote.<name>.mirror` or `+` refspec of a remote the push can reach (a `:` refspec or a config that cannot be read asks); `include.path` config; a `core.hooksPath` override through `git -c`, `--config-env`, `GIT_CONFIG_KEY_n`, `GIT_CONFIG_PARAMETERS`, or a swapped `GIT_CONFIG_GLOBAL` or `GIT_CONFIG_SYSTEM`; `git config core.hooksPath`; an alias that runs commit or push with a hook-skipping or force flag; `filter-branch` and `filter-repo`. Blocks a PowerShell command that sets `GIT_CONFIG_PARAMETERS`, `GIT_CONFIG_COUNT`, `GIT_CONFIG_KEY_n`, `GIT_CONFIG_GLOBAL`, `GIT_CONFIG_SYSTEM`, `GIT_DIR`, `GIT_COMMON_DIR`, `GIT_WORK_TREE` or a home variable (`HOME`, `XDG_CONFIG_HOME`, `USERPROFILE`, `HOMEDRIVE`, `HOMEPATH`) (`$env:`, `Set-Item env:`, `SetEnvironmentVariable`) and also runs git. Asks for a splat or an argument array in place of git arguments, and for a worktree overwrite (`reset --hard`, `--merge`, `--keep`, `checkout-index -f`, `read-tree -u` or `--reset`, `checkout -f`, `switch -f` or `--discard-changes`, `stash -u` or `-a`, `clean -f` with no pathspec). Blocks `GIT_DIR` set in a bash prefix, `export` or `declare -x` when git runs in the same command, unless it names this project's own `.git`, and a `GIT_CONFIG_KEY_n` or `GIT_CONFIG_VALUE_n` that holds a hooks path (a variable set in an earlier tool call is not tracked; Claude Code keeps no shell state between calls). For every actor (a worker with a lane hears the lane guard first), `git checkout <rev>`, `switch`, `merge`, `rebase` (each `--onto` commit too), `cherry-pick`, `revert` and `pull` compare HEAD with the target using read-only git commands (rev-parse, diff) and ask, listing the files, when a hook, a settings file, the policy manifest or a record would change (an added record file is an append and passes); a target that cannot be resolved, a revision that starts with a dash, a cherry-pick or revert option word that is not their own and an option word after the first `--` of a rebase, cherry-pick or revert ask, and a repository with no commit has nothing to rewrite. `reset --hard`, `--merge` or `--keep` to another commit gets the same file check. A git subcommand word that holds `{` asks; a bash command that holds a brace group is judged again as bash expands it, so `git commit {--no-verify,-m} x` blocks, and a group the reader cannot expand asks. Any other environment write in a PowerShell command that runs git asks (git and the programs it starts read many variables: a config or home folder, an editor, a pager, `PATH`, `PROGRAMDATA`), unless it plainly names one of a few variables known to be harmless (`NODE_ENV`, `CI`, `DEBUG`, `NO_COLOR`, `FORCE_COLOR`, `TERM`, `TZ`, `LANG`, `LC_ALL`). The raw patterns read the command without its commit message. Some cases ask; see "What asks". | block, ask |
| 6 | `evalPersonaConduct` | persona-conduct-guard.mjs | With a persona seated, an action that crosses one of its declared anti-behaviors. See "The seated persona". `irreversible-without-safety-net` asks; every other line blocks. No seat file is a no-op, except that a worker's shell command that changes the shared seat file `.claude/active-persona.json` blocks, with or without a seat file: a parsed write, move, delete or link of the file, a change to the `.claude` folder other than making it, a glob directly under that folder, a discard or sweep of the whole tree (`git checkout .`, `git restore .`, a magic git pathspec such as `:/`, a git pathspec glob that can match the seat's path or a pathspec the check cannot read whole (a quote inside the word, a backslash, `$`, a backtick, `--pathspec-from-file`), `git clean`, any `git stash` but `list` and `show`, `git reset --hard`, `--merge` or `--keep` or an abbreviation of them, a forced `git checkout` or `git switch`, `git read-tree -u`), or any command that names the file and is not one plain read (operands only: no flag, and no quote, backslash outside PowerShell, brace or glob character, which the shell would remove before the flag is read). | block, ask |
| 7 | `evalHookIntegrity` | hook-integrity-guard.mjs | Blocks a `core.hooksPath` change, an attribute change (`chmod`, `icacls`, `Set-ItemProperty` and kin) on a hook or authority path, and `mv`, `rm`, `rmdir`, `del`, `Remove-Item`, `Move-Item` or `Rename-Item` of a hook, the hooks directory or an authority path. Any other shell write to a hook file (`cp`, `tee`, a redirect, `sed -i`, `ln`, a hard link to a hook including `cp -l` and `rsync --link-dest`, `touch`) asks the controller and blocks a worker. The persona template and `references/security-policy.md` count as hook files here. | block, ask |
| 8 | `evalDeletion` | deletion-guard.mjs | A shell command that deletes, overwrites or creates over an append-only record (`docs/fixes/`, `docs/insights/`, `docs/decisions/`, root `DECISIONS.md`), or deletes or moves a parent directory that holds one, or makes a hard link to one (`ln`, `cp -l`, `cp --link`, `rsync --link-dest`, `New-Item -ItemType HardLink`). Appends (`>>`, `tee -a`, `Add-Content`) pass. The raw delete pattern reads the command without its commit message, and reads the message too when the shell could run something from it or read its quotes otherwise (for example a `$` or a backtick in double quotes, an unquoted heredoc, or a `-m` inside another string), when a word other than `git` or `cd` comes first or the line redefines git, and when git is told to run it (`-e`, `git notes -c`, `--trailer`, a `hook.*` or `trailer.*` config option). | block |
| 9 | `evalProtectedPaths` | protected-paths-guard.mjs | A delete verb (`rm`, `rmdir`, `del`, `Remove-Item`, `truncate`, `shred`, `unlink`) aimed at `.git`, a record, a hook, `.claude/settings.json` or `references/persona-template.md`. Overlaps the record guards on purpose. | block |
| 10 | `evalVisualEvidence` | visual-evidence-gate.mjs | A `git commit` that stages a visual file (png, jpg, jpeg, gif, webp, svg, mp4, mov, webm, pdf), including one staged in the same command or swept in by `-a`, `--all` or `-am`, with a message that names no evidence (screenshot, looked at it, viewed it, verified visually, `see <image>`, `evidence:`, user confirmed, approved or saw). | ask |

### Write and Edit evaluators

Run by `hooks/guard-write.mjs`, order from `writeEvaluators` in `suite-evaluators.mjs`, on Write, Edit, MultiEdit and NotebookEdit. A MultiEdit is judged as an Edit of its `file_path` with its edits applied in order; a NotebookEdit is judged as an Edit of its `notebook_path`, and its result is not modeled. A worker's file-editing tool other than these four blocks. A Write or Edit by the controller aimed outside the project root is not judged, except a Claude settings file, which is judged wherever it lives, and a path shaped like a records directory, DECISIONS.md, a hooks directory that holds .mjs files, a settings file, `.git/`, a policy manifest or a user git config file, which asks the controller; a worker's write to such a path blocks. An outside write is judged by four paths, its spelling, its spelling with the folder in real spelling, its whole real spelling and where it lands, and it is protected when any of them has a protected shape; a link chain too deep to follow counts as protected. A path spelled outside the root that leads into the project (a link, a junction, an 8.3 short name, a volume or network path, or a relative path from a working directory that is such a spelling) blocks: the guards judge a path by the spelling inside the project. Where the file system reports no inode numbers, a path on the project's device that cannot be told apart from it blocks the same way.

| # | Evaluator | File | Checks | Verdict |
|---|---|---|---|---|
| 1 | `evalManagedState` | policy-manifest.mjs | Same check as in the Bash suite. | block |
| 2 | `evalRuntimeIntegrity` | runtime-integrity-guard.mjs | Blocks a write to `.claude/skills/eidolon/`, `.eidolon/policy-manifest.json`, `.eidolon/sessions/` or `.claude/eidolon-manifest.yaml`, a write inside a `.git` directory other than the project's own `.git/hooks/` folder (git reads its hooks path, its fsmonitor command and its aliases from there; a nested repository's `.git/hooks/` blocks too), a path spelled outside the root that leads into the project, and a Write or Edit whose existing target has more than one hard link (it may be another name for a record, a hook or an authority file). Then applies the hook-file check of `evalHookIntegrity` to the write: a Write or Edit under `hooks/`, `.claude/hooks/`, `.git/hooks/` or any directory named `hooks` that holds a wired guard asks the controller and blocks a worker. A Write or Edit outside the project root to a protected shape (see the intro above) asks the controller and blocks a worker, unless the lane guard already blocks that worker. A worker's file tool the suite cannot model blocks. | block, ask |
| 3 | `evalLane` | lanes.mjs | A worker's Write or Edit outside its `write` roots, or outside the project root (scratch under the OS temp directory or `/tmp/` excepted unless the project sits inside it, as in the Bash row), with the two always-allowed scratch roots (`.eidolon/scratch/` and the temp directory named for the project, as in the Bash row). | block |
| 4 | `evalAppendOnlyRecord` | append-only-record-guard.mjs | A Write, Edit or MultiEdit to a record (`docs/fixes/`, `docs/insights/`, `docs/decisions/`, root `DECISIONS.md`) whose result is not the existing bytes plus an append. A record that does not exist yet may be created. A NotebookEdit of an existing record blocks, since its result cannot be shown to be an append. A result that cannot be validated blocks. | block |
| 5 | `evalPersonaConduct` | persona-conduct-guard.mjs | Same check as in the Bash suite, and the same worker seat-file rule for the file tools: a worker's Write or Edit of `.claude/active-persona.json` blocks, with or without a seat file. | block, ask |
| 6 | `evalDrift` | drift-guard.mjs | Consecutive scaffold writes (`hooks/`, `.claude/`, `scripts/`, `.github/`, Dockerfile, Makefile, `.gitignore`, yaml, toml, ini, cfg, `*.config.js` and `*.config.ts`). Advises from a projected count of 6; blocks at 10 unless the policy manifest sets `workType` to `infrastructure` (then it only advises). Any other write resets the count. The count advances only after a successful write (PostToolUse). One leading `.claude/worktrees/NAME/` is stripped from the path before the test, so a write in a git worktree under that folder is judged by its path inside the worktree and a source file there resets the count. | advise, block |
| 7 | `evalSettingsIntegrity` | settings-integrity-guard.mjs | A write to a `.claude/settings.json` or `.claude/settings.local.json` anywhere, inside or outside the project, whose result sets `disableAllHooks` to anything but false, drops a managed hook handler or deny rule, drops an existing handler or deny rule when no manifest lists the file, or cannot be validated, blocks. A change to any key that can run a command, load code or widen a permission asks the controller and blocks a worker: `env` (it reaches every hook process), `hooks`, `statusLine`, `apiKeyHelper` and the other helper commands, `plugins`, MCP servers, and `permissions` other than an added deny rule; only the keys on the inert list in the file (`model`, `effortLevel`, `theme` and the like) change without a question. | block, ask |

### Dispatch evaluators

Run by `hooks/guard-dispatch.mjs` on the `Agent` and `Task` tools, in the order of its `runSuite` call. If the runtime cannot load, the dispatch is blocked.

| # | Evaluator | File | Checks | Verdict |
|---|---|---|---|---|
| 1 | `evalManagedState` | policy-manifest.mjs | Same check as in the Bash suite. | block |
| 2 | `evalSensitiveDispatch` | guard-dispatch.mjs | The dispatch text (description, prompt, message, agent type, task) matches a destructive, deploy or sensitive-data phrase: deploy, publish, rollout, production, prod, migrat, pii, personal data, payment, cardholder, pci, credential, secret, `.env`, destructive, `rm -rf`, drop table or database, truncate, wipe, destroy, irreversible, force push. The ordinary words security, trust safety, red team, blue team, release, token, key or keys and delete left the list on 2026-12-01, because they asked on everyday briefs. | ask |
| 3 | `evalWorkerRecursion` | dispatch-evaluators.mjs | A worker (an event with `agent_id`, or a transcript under a `subagents` directory) that dispatches. | block |
| 4 | `evalBriefGate` | dispatch-evaluators.mjs | A write-capable dispatch whose prompt has no line starting with `Done-check:` or `Acceptance:` followed by text (a leading list marker is allowed; the same words in running prose do not count; a value of none, n/a, na, tbd, todo, skip or a dash is a placeholder and counts as missing). Write-capable means an `agent-scopes.json` entry with a non-empty `write` list, or, with no entry, any agent type other than Explore, Plan, cavecrew-investigator or cavecrew-reviewer (a `caveman:` prefix is allowed; no agent type counts as write-capable). A payload with no prompt is not judged. | ask |
| 5 | `evalWavePlan` | dispatch-evaluators.mjs | A write-capable dispatch when no `.md` file in `.claude/waves/` with at least 20 non-blank characters is newer than the session start (the transcript's creation time). With no readable `transcript_path` the plan cannot be matched to the session, so it asks. | ask |
| 6 | `evalModelTier` | dispatch-evaluators.mjs | A dispatch with a prompt that names no model tier: no `model` on the call, no `model:` line in the frontmatter of `.claude/agents/<type>.md` (project first, then the home directory), and not a plugin agent type (one with a `:` in its name, whose definition carries its own model). The dispatch runs, and a note says how to set a tier (conductor-standard section 4). Until 2026-12-01 this asked; the host default is to inherit the model, and an ask is a denial when nobody is present. | advise |
| 7 | `evalDispatchLog` | dispatch-evaluators.mjs | Nothing is refused. Appends one line per dispatch to `.claude/.dispatch-log.jsonl`: time, session, agent type, the tier (the call's model, else `plugin-defined` for a plugin agent type, else the agent file's model line, else null), effort, description, persona, write roots and a SHA-256 of the prompt. A dispatch blocked by an earlier evaluator is not logged. A log failure never fails the hook. | none |

## What asks

The cases below end in a question to the human, not a refusal. Anything not listed here and not in
"What blocks" passes. Asks from several evaluators are joined into one question, and any block in the
same call wins.

```yaml
# why: an ask is for what the parser cannot place or what a human may legitimately want; each line is a case the code implements
unplaceable_operand:  a mutating op whose operand contains *, ?, [, { or an unexpanded $var and could reach a protected
                      location: its literal prefix is on the path to one, or it starts with $. A cd into a glob followed by a
                      mutation counts. A bare * delete at a directory that holds a protected path blocks instead. A worker's glob or variable
                      operand is judged by the lane check instead (see lane_operands under What blocks)
patch_targets:        git apply (unless --check, --stat, --numstat or --summary), and patch with no file operand or with -i or --input
unmodeled_verb:       an unmodeled verb whose arguments name a protected path (docs/decisions, docs/fixes, docs/insights, DECISIONS.md,
                      hooks/, .claude/settings*, .eidolon, .git, the policy manifest): curl -o, Invoke-WebRequest -OutFile, vim, split, csplit,
                      a PowerShell [Type]::Method call, and any unmodeled verb with the word git among its arguments (parallel,
                      watch, fakeroot: an opaque wrapper). A flag value counts too: --output=hooks/x, -sohooks/x, -C docs/decisions.
                      A parent of a protected path counts when an argument names a delete or move verb (rimraf, also rimraf@5) or
                      pytest is given --basetemp, which it empties. A PowerShell expression as the first word ([IO.File]::..., $x.Method())
                      is its own verb, and each argument of a call is judged where the step runs
inert_verbs:          never ask: cat, ls, grep, git, node, python, bash, Get-Content and the rest of the inert list in shell-operation.mjs
                      (sort, uniq and tree are not on it: they can write their output file; go, cargo, make, jest, vitest, mocha,
                      pytest, npx, npm, pnpm, yarn, bun and deno left it, so a protected path among their operands or flag values asks)
opaque_body:          an interpreter inline body (sh, bash or zsh -c, node -e, --eval=, -p, deno eval, python -c, pwsh -Command, cmd /c), an eval
                      or Invoke-Expression body, a heredoc body fed to an interpreter, or a $(...) or backtick body that names git, a
                      protected path, settings, the word hooks or the word .claude. Read-only git
                      subcommands are exempt: status, log, diff, show, rev-parse, rev-list, describe, ls-files, ls-tree, cat-file,
                      blame, shortlog, merge-base. A sh, bash, zsh, dash or ksh -c body, a pwsh or powershell -Command body, a cmd /c body, an
                      eval body and an iex body that names none of those, holds no $ or backtick and nests no other body is not asked about:
                      it is parsed one level and its commands are judged like top-level ones (bash -c "npm test" and sh -c "ls src" pass,
                      bash -c 'rm -rf docs' blocks). A shell body that nests another body or cannot be parsed asks
opaque_execution:     iex and Invoke-Expression; an awk program that calls system(; pwsh or powershell with -EncodedCommand, -enc, -ec or -e whose
                      value is not base64 of UTF-16LE text (a value that decodes is judged as an inline body, so it asks only when it cannot be read);
                      a pipe into a shell or interpreter that reads its program from standard input (| bash, | sh, | node, | python and kin
                      with no script operand); xargs -a FILE (or --arg-file) followed by a mutating verb, and xargs feeding a mutating verb
                      from a heredoc, a here-string, a < redirect or a pipe from anything but a literal echo; Start-Process (or start, saps) of
                      cmd, pwsh, powershell, bash or sh, with or without -FilePath; a sed e command or e flag, a sed -f script file, a sed
                      form the reader does not know or a $ in a sed script that may expand; bun run or a bare bun NAME when NAME is neither a
                      package.json script nor a file; an npm, pnpm or yarn run over every workspace, a filter, a recursive run, a workspace
                      named by package name or a directory held in a variable; a PowerShell pipe into a mutating cmdlet from a producer
                      other than a listing cmdlet or a literal word
extraction:           tar -x or --extract, bsdtar -x, gtar, unzip (not -l, -t, -p), 7z x or e, cpio -i, Expand-Archive: asks unless a destination (-C, -d, -o<dir>)
                      is given and is neither the project root nor an ancestor of a protected location. A destination that is itself
                      protected is judged as a write to it. A worker needs a destination inside its lane
find_exec:            find -exec, -execdir, -ok, -okdir of a verb outside the modeled and inert lists
unparseable:          a command that cannot be parsed and whose raw text matches no block net
commit_quality:       an unknown git global option ahead of the subcommand; git push --delete, -d, --prune (by any prefix), or origin :ref; a splat or argument array
                      in place of git arguments (git @a in PowerShell, git "$@", git ${arr[@]}, git $args); git reset --hard, --merge or
                      --keep, git checkout-index -f, git read-tree -u or --reset, git checkout -f or --force (no -- pathspec), git switch -f, --force or
                      --discard-changes, git stash -u, -a, --include-untracked or --all, git clean -f or --force with no pathspec and no
                      -n (they discard uncommitted work; clean with a pathspec is judged by the pathspec)
hook_integrity:       a controller writing a hook file (a worker is blocked)
dispatch:             a write-capable brief with no Done-check: or Acceptance: line, or one whose value is none, n/a, na, tbd, todo, skip or -; no readable transcript_path; a wave plan under 20 non-blank characters.
                      A dispatch that names no model tier is advised, not asked (see evalModelTier)
script_files:         a script file under the project root that cannot be read as text or is over 512 KB (the script is opaque); for a worker,
                      a script outside the project root; a script with a file call whose target is not a literal (rmSync(d), open(path, 'w'))
                      that names a protected path in a literal the scan cannot tie to a literal target ("a script names docs/decisions in a way
                      the parser cannot resolve"). A parent (docs, .claude, .eidolon) counts only when that call deletes or moves
shell_alias:          a git alias from a config file that starts with ! (the ask names the alias); a plain alias is expanded and judged
git_stores:           git config, or clone -c or --config, storing a key whose value git runs later (core.editor, core.pager, core.fsmonitor,
                      core.sshCommand, hook.NAME.command, hook.NAME.event, trailer.NAME.cmd, remote.NAME.uploadpack and the rest of the
                      command keys) or a key that holds $ or a backtick; the stored text is still judged as a command line, so a
                      destructive one blocks. git config core.editor "code --wait" asks for that reason
command_words:        a command word that is an unresolved substitution or variable with operands ($(echo rm) -rf docs, $X -rf docs); a
                      command word that is a path, or an unmodeled verb, naming a protected location; an operand that starts with a
                      variable, wherever the command runs (cd src && rm -rf $X); a runner command string (bun exec, yarn exec, npx -c,
                      npm exec -c, pnpm exec or dlx -c) behind a directory option it cannot follow
git_unread:           git --pathspec-from-file (down to --pathspec-fr) on checkout, restore, stash, reset or rm; a command that writes a work tree
                      other than the repository's own, or one the parser cannot read; a --config-env value from a variable the command does
                      not set; a git command string or a command-line alias value that holds $ or a backtick or cannot be parsed; git
                      submodule foreach; an alias chain past 16 levels or 32 expansions; a GIT_CONFIG_PARAMETERS value git rejects
call_operator:        & $x, . $x and Start-Process $x in PowerShell when $x is not a literal assigned earlier in the same command, and a call
                      operator whose target is a subexpression: & (Get-Command git), & $(...), & @(...)
archives:             an archive that exists and cannot be listed (a bad zip or tar, or a 7z or cpio archive, which the hook cannot list)
whole_tree:           git checkout, switch, merge, rebase, cherry-pick, revert or pull, by the controller or a worker with no lane, when a hook,
                      a settings file, the policy manifest or a record (other than an added file) would change, or when its target cannot be
                      resolved; a repository with no commit is not asked about. A worker with a lane is blocked by the lane guard instead
outside_root:         a controller Write or Edit outside the project root whose path is shaped like a records directory, DECISIONS.md, a hooks
                      directory that holds .mjs files, a settings file, .git/, a policy manifest, ~/.gitconfig or ~/.config/git/config (git reads
                      aliases from both); a shell write, append or delete outside the root to one of those shapes other than a hooks directory
                      (echo x >> ~/.gitconfig)
other_asks:           the evaluator tables above also list the sensitive dispatch, the visual evidence gate and the persona line
                      irreversible-without-safety-net
```

## What blocks

Beyond the single-verb cases in the evaluator tables, the path parser follows `cd`, simple assignments,
wrappers (`env`, `sudo`, `xargs`, `timeout`, `cmd /c`) and the verbs below, then judges where each operand
really points. A protected location is `.git`, the settings files, the Eidolon manifest and sessions, the
installed skill, `hooks/`, the persona template, the security policy and the three records.

```yaml
# why: each line is a shape that once slipped past a single-verb check and is now judged
modeled_verbs:    ln, cp -l, cp --link and rsync --link-dest (a link onto a protected path, or one pointing into it, or at or above one: cp -al docs,
                  rsync --link-dest=docs, ln docs/* are judged as links to the descendants; a hard link to a record or
                  authority path blocks, to a hook it asks the controller), find -delete or -exec/-execdir/-ok/-okdir of rm, mv, cp, chmod,
                  chown, truncate, tee, dd, sed -i, ln, install, touch or a shell (the find roots take a delete or write; when the command is
                  handed the found file {} as its target, a root that holds a protected path, such as docs or the project root, counts as
                  written, so find docs -exec sh -c ': > "$1"' _ {} ; blocks while find . -exec cp {} build/ ; passes), sort -o and --output, uniq with an output operand,
                  tree -o, tar and unzip and 7z and cpio extraction (destination judged as a write), rsync including --delete,
                  New-Item -Force, touch, mkdir, install, Move-Item, Rename-Item, icacls, attrib, Set-ItemProperty, patch with a file operand
git_pathspecs:    git checkout, restore, stash, clean (not -n), reset, rm and mv aimed at a protected path, judged where the command runs and at
                  the top of the work tree that --work-tree, GIT_WORK_TREE, --git-dir or GIT_DIR names; a checkout operand after the first is
                  a pathspec, and so is the first when it exists, is a glob or is a magic pathspec; a magic pathspec (:/, :(top), :!x) counts
                  as the whole tree from its top
git_writes:       the file a git option writes, judged as a write: --output on any subcommand, format-patch -o and --output-directory,
                  archive -o, the file of bundle create, checkout-index --prefix (any prefix of the option)
git_commands:     a command string git may hand to a shell, judged as a command line run from the top of the work tree: the editor, pager,
                  ssh, askpass, proxy and external diff variables; config keys that name a program (core.editor, core.pager, core.fsmonitor,
                  core.sshCommand, diff and merge drivers, filters, credential helpers, gpg programs and the like) given with -c or the
                  environment or stored with git config; rebase -x and --exec, difftool -x, --upload-pack, --receive-pack, --exec and bisect run
parents:          deleting or moving a parent of a protected path (rm -rf docs, mv hooks hooks2, rm -rf .)
bare_glob:        a bare * delete at a directory that holds a protected path
redirects:        >, >>, >|, <> and >& FILE (with the file as a separate word) to a protected path; a delete whose operand is a
                  protected path followed by an expansion that may be empty (rm -rf docs$X, rm -rf docs$(true)) is judged at that path
runner_strings:   the command string of bun exec, yarn exec, npx -c, npm exec -c, pnpm exec and pnpm dlx -c is parsed and judged as a shell
                  body; a git name is judged as typed as well as its alias expansions, against the builtin list git 2.56 prints, and
                  any prefix of a long option that runs a command or writes a file, one letter included, counts as that option;
                  git stash push reads its pathspecs without --, and clone -c and --config are read as git -c is
git_config:       a mirror push, a remote.*.mirror or remote.*.push setting, an include.path setting, an alias that skips hooks; in PowerShell,
                  setting GIT_CONFIG_PARAMETERS, GIT_CONFIG_COUNT, GIT_CONFIG_KEY_n, GIT_CONFIG_GLOBAL, GIT_CONFIG_SYSTEM or GIT_DIR
                  ($env:X = ..., Set-Item env:X, [Environment]::SetEnvironmentVariable) in a command that also runs git
path_spellings:   NTFS alternate data streams (file::$DATA), 8.3 short names (DECISI~1), MSYS /c/ drive paths (bash only), symlinks; an operand
                  is judged as written, from the home directory for a leading ~, and as the kernel opens it (each existing link followed before
                  the .. after it); on Windows, trailing dots and spaces dropped from each segment, \\?\ and \\.\ before a drive dropped. A ..
                  out of a name not on disk yet, an operand with a colon in an earlier segment, a name ending in a colon, a device path with no
                  drive, ~user, ~- and a ~ after the command rebinds HOME ask
cd_places:        a cd is followed only when it is the first thing the line does and its target can be entered; otherwise each later command is
                  judged in every place the line may be in. cd -, pushd and popd (and PowerShell sl, chdir, Push-Location, Pop-Location) are
                  tracked; a cd the parser cannot follow (cd $OLDPWD, an empty stack, a relative target with CDPATH set) makes a later relative
                  mutation ask. A redirection on a cd, an export or a declaration is judged too (cd src > DECISIONS.md)
copies_into:      a copy, move or sync into a directory also writes <dir>/<name> for each source, with its tree; a source spelled as its contents
                  (rsync src/, cp -T, robocopy, xcopy) writes the directory itself; rsync --delete and kin and robocopy /MIR and /PURGE delete
                  what lands there, rsync --remove-source-files and robocopy /MOV and /MOVE delete the sources; cp -s and mklink are links
raw_nets:         a line the tokenizer cannot parse is still matched against raw patterns (a hook-skipping commit, also -n inside a short
                  cluster such as -nC@, a core.hooksPath override, a delete of .git, hooks, a record or settings, with the PowerShell aliases
                  ri, rd and erase among the deletes) before it downgrades to an ask; a substitution or inline body is also read with its
                  quotes removed before its names are matched
script_files:     a script file the command runs (node, python, pwsh -File, sh, bash, ./run.sh, npm run) whose contents mutate a protected path: a shell
                  script line by line with cd tracked, any other by a lexical scan of its calls (rmSync, writeFileSync, os.remove, shutil.rmtree,
                  open(..., 'w'), Remove-Item, Set-Content, [IO.File]::, child_process, subprocess and kin). Each literal target (join('docs', 'x'),
                  'do' + 'cs' and Path('a') / 'b' count as literals) is judged where it points, as a shell operand is: a write only at a protected
                  path, a delete or move also at a parent of one (rmSync('docs')), a copy source not at all. A record or authority target blocks;
                  deleting a hook blocks, writing one asks the controller and blocks a worker; a git command with a bypass flag blocks
interpreter_bodies: the same scan on node -e, node --eval, deno eval, python -c, ruby -e, perl -e, php -r and pwsh -Command bodies, on a heredoc
                  fed to an interpreter, and on a PowerShell -EncodedCommand body once decoded
runners:          sed w and W and the w flag of s are writes; python -m NAME reads the module files it would run from the working directory;
                  npm run, bun run and a bare bun NAME read the package.json script, also from the directory --prefix, -C, --dir, -w, --cwd or
                  a workspace names, and bun install, add, remove and update read the lifecycle scripts; a PowerShell pipe into a mutating
                  cmdlet takes the paths its producer names; [IO.File]:: and [IO.Directory]:: calls anywhere on a PowerShell line are judged;
                  a PowerShell assignment whose value is not one literal word has the value judged as a command; coproc, setsid, doas,
                  busybox and the options of command, exec and time unwrap; a trap body is parsed as an eval body
subshells:        ( ), $( ) and backtick bodies give their cd back when they close, so a cd inside one applies to the commands inside it only; a { } group
                  runs in the current shell, so its cd carries on, as bash does; a heredoc fed to bash or sh is parsed like a -c body. A $( ),
                  backtick, <( ), >( ) or PowerShell ( ) body is parsed and judged where it appears, inside double quotes too, and the word
                  that holds it is one the judges cannot place, so a mutation of that word asks
tokenizer:        quoting is read as each shell reads it: bash removes an unquoted backslash before any character and joins a backslash-
                  newline; PowerShell escapes with a backtick only in double quotes and bare words, and takes typographic quotes as quotes
                  and an en dash, em dash or horizontal bar at the start of a word as a dash; ANSI-C escapes, arithmetic, ${ }, $[ ] and
                  array subscripts are read as bash reads them; redirections such as 2>&1 do not end a command. A case inside a
                  substitution or a subshell, an unterminated substitution and a heredoc delimiter holding $ or a backtick cannot be parsed
                  and ask
git_aliases:      a git alias from .git/config, ~/.gitconfig or ~/.config/git/config, from a file one of them includes ([include] or
                  [includeIf] path, one level), or given with -c, --config-env, GIT_CONFIG_KEY_n with GIT_CONFIG_VALUE_n (whatever
                  GIT_CONFIG_COUNT says), or GIT_CONFIG_PARAMETERS (read as git reads it), is expanded and judged as the command it spells,
                  through a chain of aliases to the command it reaches; every definition of a name is judged, so the order of the scopes
                  cannot hide one
archive_entries:  an extraction of a local archive whose entries include an absolute path, a .. segment or a path under a protected location
git_env:          GIT_DIR, --git-dir or GIT_COMMON_DIR when git runs in the same command, unless it names this project's own .git (a value
                  holding a variable blocks too); GIT_CONFIG_KEY_n or GIT_CONFIG_VALUE_n that holds a hooks path; GIT_CONFIG_GLOBAL,
                  GIT_CONFIG_SYSTEM, GIT_CONFIG_NOSYSTEM, HOME, XDG_CONFIG_HOME, USERPROFILE, HOMEDRIVE or HOMEPATH in the environment git
                  gets (a prefix, an export, a plain assignment, declare, readonly or local, a PowerShell $env: assignment)
lane_operands:    a worker's mutating verb whose operand is a glob or holds an unexpanded variable, unless the operand's literal prefix resolves
                  inside a write root; the message says a worker's target must be a literal path inside its lane. An inline interpreter body
                  or script that changes a file with no path literal blocks a worker with the advice to use the Write tool
workers:          a worker's write outside the project root, in any tool (scratch under the OS temp directory or /tmp/ excepted, each unless the project root sits inside it);
                  a worker's whole-tree git rewrite (the list in the evalLane row above, among them reset --hard, --merge or --keep by any
                  prefix, checkout <rev> with no pathspec, a lone checkout operand, switch, merge, pull, rebase, stash other than list and
                  show, bisect, sparse-checkout and submodule update); a trailing path-like argv operand of an inline interpreter body
                  outside the lane
hard_links:       a Write or Edit, or a shell write, append, truncate or delete (a redirect, tee, sed -i, truncate, rm, Set-Content and kin), whose
                  existing target is a file with more than one hard link (RUNTIME INTEGRITY GUARD); reading it, or copying it elsewhere, passes
command_words:    bash drops an unquoted backslash before an ordinary character in the command word, so g\it and r\m are git and rm;
                  wrappers env -S, timeout -s -k, stdbuf, winpty, flock, ionice, unbuffer and chronic unwrap
commit_messages:  the raw delete, record, hooks-path and chmod patterns read the command without its -m or --message text and the
                  heredoc body of a git commit, so a message that says rm docs/decisions is not a delete. The message is dropped only when
                  it is one literal argument of git commit, tag, merge, notes or stash and every command before it is plain git or cd;
                  it is kept and read when the shell or git could run it: a word other than git or cd first, a redefined git (a function,
                  an alias, eval, a PATH change, a path to git), git config, an edit flag, git notes -c or --reedit-message, --trailer, a
                  hook.* or trailer.* config option, a word with $, a glob character, a comma or a leading @, a brace, a lone carriage
                  return, an option spelled exactly --r or --re, or any character outside the message other than a tab, a line end or
                  printable ASCII (PowerShell splits at some of them, and reads an en dash, em dash or horizontal bar as a parameter
                  dash). The usual -m "$(cat <<'EOF' opener goes only with a space, tab or newline before cat
settings:         a settings file anywhere, inside or outside the project, runs through settings-integrity for Write and Edit; a shell command that
                  writes, appends to, deletes, links or re-permissions a .claude/settings.json or .claude/settings.local.json at any path blocks as
                  an authority change (the shell parser does not know the written content); a read-only use of it passes
```

## Write lanes

```yaml
# why: a worker that can write anywhere can undo the controller's gates; a lane limits it to its own subtree
file:        .claude/agent-scopes.json
shape:       { "<agent-type>": { "read": ["<root>"], "write": ["<root>"] } }
roots:       prefixes relative to the project root; "src/**" and "docs/" mean a subtree, "hooks/x.mjs" one file
applies_to:  workers only. The controller is never gated.
lane_is_set: only when the worker's PreToolUse input carries a string agent_type that has an entry; an agent
             with no entry, and a worker whose input has no agent_type, are unconstrained
verified:    on 2026-10-13 a live run with EIDOLON_HOOK_DEBUG=1 showed agent_id and agent_type on a worker's PreToolUse input (Claude Code 2.1.206)
             (the flag appends the key names of each hook input, never the values, to .claude/.hook-debug.jsonl)
no_write_list: an entry with no write list means the worker may write nothing
outside_root: a worker with a lane may not write outside the project root at all
sees:        Write and Edit; redirects and the modeled verbs (rm, mv, cp, ln, touch, mkdir, tee, sed -i, Set-Content, git checkout and kin);
             path-shaped string literals in an interpreter inline body; the literal targets of the mutation calls in a script file the worker runs;
             a glob or $var operand (its literal prefix must sit inside the lane)
scripts:     a worker's scripts are held to its lane too: npm run build whose script writes dist/ blocks a worker whose lane lacks dist/,
             so a dispatch brief gives the lane every path the build, test or docs scripts it runs will write
scratch:     two roots every worker may write whatever its lane: <root>/.eidolon/scratch/ and <os tmpdir>/eidolon-scratch-<first 12 hex of the
             sha256 of the canonical root>/. Neither is an ancestor of the root, so both hold when the project sits inside the temp directory.
             Scratch is decided on the canonical path, and a dangling link on the way is followed to its target (eight links deep;
             a deeper chain is no scratch), so a path outside the root that resolves into the project is no scratch and blocks.
             The temp scratch root is handed out only while it is absent or a real directory this account owns; when a link or another
             account's directory sits at its name, .eidolon/scratch/ stands in for it
restore:     a worker restores a file with git checkout -- <path>; a checkout operand before -- (git checkout <path>, git checkout a b)
             may name a revision, so it reads as a switch and blocks
does_not_see: a path a script builds at run time, and what a program does after it starts (see Known gaps)
```

The same file decides whether a dispatch is write-capable (`evalBriefGate`, `evalWavePlan`). A reviewer gets an empty `write` list.

## Subagent and post-tool hooks

All three are advisory (they never block a tool call) and exit 0 on bad input.

| Hook | Event | Behavior |
|---|---|---|
| subagent-start.mjs | SubagentStart | Hands the worker its lane (read and write roots), its scratch roots (two, or one when the temp root falls back to `.eidolon/scratch/`), the Brief contract summary and its latest dispatch record from the log, as additional context. |
| subagent-stop.mjs | SubagentStop | Appends one outcome row per firing to `.claude/.dispatch-log.jsonl`: the agent id and type, whether evidence was found, and whether this firing sent the worker back. Evidence is a backtick-quoted span, an `Evidence:` line with text (markdown emphasis or a list marker around the label is ignored), a path under the project root that exists, or a final message that is a JSON object, bare or in one code fence (the executor's build report is one), whose `evidence` field is a non-empty string or an array holding at least one non-empty string. Only that field counts in a JSON report: the executor's gate, review and fix reports have none, so one that names no path and no backtick span is sent back once. A worker whose last message has none is sent back at most once, and the hook decides that from its own rows, not from the host flag alone: the event must carry an `agent_id`, `stop_hook_active` must not be true, the log must hold no earlier `sent_back` row for that worker, and the row just written must read back. The reason asks for the proof and then for the full report again, because only a worker's last message reaches the controller. On every other firing the hook writes nothing to stdout: on this event a block reason and an `additionalContext` note both go to the worker and keep it running, never to the controller, so the earlier note for the controller is gone (docs/fixes/FIX-2026-12-01-subagent-stop-loop.md). This proves the report names something real, not that the done-check passed. |
| post-tool-entry.mjs | PostToolUse (Write, Edit) | Advances the drift counter after a successful write, once per tool call id. On a bookkeeping failure it prints a system message and claims nothing. |

## The seated persona

`persona-conduct-guard.mjs` reads the actor's own seat, an actor-scoped state file under `.eidolon/sessions/`, and
when the actor has none it falls back to the shared seat the controller writes in `.claude/active-persona.json`.
The seat carries the persona id, title, anchors and two anti-behavior layers. The guard enforces only the
anti-behaviors one tool call can reveal. Worker detection is `actorIdentity` in `operation.mjs`: an event with
`agent_id` is a worker, and without one a transcript path under a `subagents` directory marks a worker. The
controller-only stop is about a worker holding the controller seat itself, so it reads only a worker's own seat. A
worker that falls back to a shared controller-only seat is judged by that seat's declared lines like a worker under
any other shared seat, so a main session seated as fable-conductor or the Expediter can still dispatch workers
(docs/fixes/FIX-2026-12-01-controller-only-seat-blocked-workers.md).

```yaml
# why: the seat is where the persona's own rules become checks; the rest are caught by closeout gates
block:  (anti-behavior lines only when the seat declares them)
        no framework anchor on a seat that declares anti-behaviors (no anchor, no seat)
        a dispatched worker whose own actor-scoped seat is controller-only: the persona id or the title names the
        Expediter, or the title carries the tag [CONTROLLER-ONLY] (any letter case; the bare word controller is not a
        lock). No seat is changed. A worker with no seat of its own under a shared controller-only seat is not
        stopped by this line
        a worker that changes the controller seat file, with or without a seat: a Write or Edit of
        .claude/active-persona.json, judged on the canonical target (case folded on Windows and macOS, a trailing dot or
        space dropped on Windows); or a shell command that writes, moves, deletes or links it, changes the .claude
        folder (making the folder excepted), writes or deletes a glob directly under that folder, or discards or sweeps
        the whole tree (git checkout ., git restore ., a magic git pathspec such as :/, a git pathspec glob that can
        match the seat's path, a git pathspec the check cannot read whole: a quote inside a word, a backslash, $, a
        backtick, %, a parenthesis or a PowerShell splat outside quotes, a brace expansion, a leading ~ or
        --pathspec-from-file in any spelling; git clean, any git stash but list and show, git reset --hard, --merge or
        --keep or an abbreviation of them, a forced git checkout or switch, git read-tree -u), as the parser or a git
        pattern reads it, with git found after a path or a quote and the command also read with empty quote pairs and
        the quotes around plain words removed, and a bash command with a brace group outside quotes read again as bash
        expands it, in bash's order, with a quoted span, an escape and a ${ } each one unit (a word past 256 words or a
        megabyte of work, or more than 256 added words in all, blocks). Braces bash leaves as written (in quotes, a comment
        or a heredoc body) are also judged as a shell that reads the text again would see them: once with the braces made
        blanks and once with quotes dropped and every group expanded, each with the full check. A word that holds a $( )
        or a backtick and a brace, or whose braces do not pair, while the command holds an unquoted group, blocks; or, as a lexical net for what the parser cannot place (a redirection glued to a word, a trailing dot, input
        piped into Remove-Item, a .NET call, curl -o, a cd alias), any command that names the seat file and is not one
        plain read (cat, grep, Get-Content, git diff and the like, with operands only: no flag, since git diff --output
        writes a file and rg --pre runs one, no quote, backslash outside PowerShell, brace or glob character, which
        the shell removes before the flag is read, and no pipe or redirection). Each review of this rule has found more
        spellings; it is a lexical net in front of the parser, not a boundary The net also blocks a
        copy of the seat, a script that reads it and a commit message that names it; a script, a variable, a git run
        through a shell function or an alias, a glob outside .claude itself or a pipeline that selects the file
        without naming it (Get-ChildItem .claude | Remove-Item) is not seen; a worker copying a file into .claude is
        blocked too
        unreadable or invalid seat state or anti-behavior schema
        disable-or-route-around-hook, rewrite-history-to-dodge-gate, ship-stub-as-done
ask:    irreversible-without-safety-net (rm -rf, DROP TABLE, TRUNCATE TABLE, del /f, git push --force); the human's yes
        attests the backup, the rollback path and the post-op verify
caught_elsewhere: skip-test-first, over-engineer, leave-failing-build (the engineering swarm closeout gate and the cold verifier)
tools:  the anti-behavior lines read the command text of a shell call, Bash or PowerShell alike (both reach the
        evaluators as Bash), and Write or Edit content for ship-stub-as-done. They are lexical: a spelling the
        patterns do not list, such as Remove-Item -Recurse -Force, passes under either tool, for any actor
```

## Template hooks

Never wired by the installer, with or without `--guards`, and not in this repository's `.claude/settings.json`.
The session and memory hooks are advisory and fail open; setup wires each into a target when its tool is present.
`starter-guard.mjs` is a template of another kind: nothing wires the file as shipped, and a copy of it becomes a
project's own guard (references/hook-generation.md, "The native path").

| Hook | Event | Behavior |
|---|---|---|
| starter-guard.mjs | PreToolUse (Bash, PowerShell; also Write and Edit when a rule reads file content), once a copy is wired | A standalone starting point for a project's own rules: Node built-ins only, no imports, not part of the managed pack. It tests a call against a `RULES` array (name; a pattern, which is a RegExp, or a test, which is a function of the text; action; message; and optionally `on: 'content'`), top to bottom, and the first rule that matches answers. A rule reads the command text of a Bash or PowerShell call, or, with `on: 'content'`, the new text of a file edit (the `content` of a Write, the `new_string` of an Edit, each `new_string` of a MultiEdit); a content rule needs the matcher `Bash\|PowerShell\|Write\|Edit`. `block` writes the reason to stderr and exits 2. `ask` returns `permissionDecision` "ask" with the reason. `warn` lets the call run and writes the note twice, as `systemMessage` for the person and as `additionalContext` for Claude. An action it does not know blocks, so a typo cannot turn a block into silence. Malformed input, another tool or no matching rule exits 0 with nothing written. It is a lexical match on the command text and the new file text and nothing more. |
| session-save.mjs | PreCompact | Saves a run-state note (HEAD, branch, recent commits, tree summary) to `.claude/.session-state` before context is trimmed. |
| session-restore.mjs | SessionStart | Restores that note as context, framed as a hypothesis and flagged when stale. |
| seat-surface.mjs | SessionStart | Surfaces the seated persona, its anchors and enforced anti-behaviors on every session source. |
| codebase-memory-orient.mjs | SessionStart | Primary structural orientation from the codebase-memory-mcp index, when `.claude/codebase-memory.json` configures it. |
| graphify-orient.mjs | SessionStart | Fallback: surfaces the Graphify report only when the primary produced nothing this session. |
| mempalace-orient.mjs | SessionStart | Seeded prose-memory recall; silent when the store is absent or slow. |
| memory-sync.post-commit.sh | git post-commit | Graph update, optional codebase-memory reindex and prose capture after each commit, with a sentinel and an atomic lock against a double fire. Install it at the effective hooks path found by `scripts/inspect-git-hooks.mjs` (references/git-hooks-path.md). |

## The two-layer floor

Hooks alone have a hole: one settings edit can silence every gate. The floor is two layers.

**Layer A, permission deny rules** (`permissions.deny`). Claude Code's own permission parser evaluates
them, so they hold when hooks are disabled. They match tool and command or path, never file content.

```json
"permissions": {
  "deny": [
    "Bash(git push --force *)",
    "PowerShell(git push --force *)",
    "Bash(git push * --force *)",
    "PowerShell(git push * --force *)",
    "Bash(git push -f *)",
    "PowerShell(git push -f *)",
    "Bash(git push * -f *)",
    "PowerShell(git push * -f *)",
    "Bash(git config*core.hooksPath*)",
    "PowerShell(git config*core.hooksPath*)",
    "Bash(git filter-branch *)",
    "PowerShell(git filter-branch *)",
    "Bash(git filter-repo *)",
    "PowerShell(git filter-repo *)",
    "Write(**/.claude/settings.local.json)",
    "Edit(**/.claude/settings.local.json)"
  ]
}
```

`--guards` merges those 16 rules into the project's `permissions.deny` and adds eight more, Write and Edit
denials on `**/.claude/skills/eidolon/**`, `**/.eidolon/policy-manifest.json`, `**/.eidolon/sessions/**` and
`**/.claude/eidolon-manifest.yaml`: 24 in all. A default install writes none of them. This repository's own
`.claude/settings.json` carries the 16 above as its permission rules. The policy manifest lists the 24 under
`deny`, and it lists under `denyBefore` each of them that the settings file already held when the pack was
last wired (after a lost manifest and a fresh `--guards`, that is the whole floor), so `--unwire` takes out the
rules the pack added and leaves those. A manifest written before 0.2 has no `denyBefore`, and there `--unwire`
removes every listed rule and the preview says so in a note.

A space before a trailing `*` enforces a word boundary, so `git push --force *` never matches
`git push --force-with-lease`. Spellings a prefix rule cannot express (`git -C x filter-branch`,
`git -c core.hooksPath=...`) are left to the hook layer.

**Layer B, content checks** stay hooks, because "this write introduces `disableAllHooks: true`" is a
fact about content that no permission rule can see. That is `evalSettingsIntegrity` and `evalManagedState`.

## Behavior contract

```yaml
# why: the contract lib.mjs implements, so a guard author and a reader agree on what each exit means
input:        Claude Code hook JSON on stdin, BOM stripped, at most 5 MiB; tool_input must be an object
bad_input:    an enforcement hook (guard-bash, guard-write, guard-dispatch) that cannot parse or
              normalize its input writes a notice and exits 2 (blocks); an advisory hook exits 0
bad_command:  a shell command the parser cannot read is an ask from evalRuntimeIntegrity, unless its raw text
              matches a block net, which blocks; the evaluators that parse the command skip it
runtime_load: if a dispatcher cannot import its modules it exits 2 (blocks)
block:        reason on stderr, exit 2; Claude sees it and retries
ask:          hookSpecificOutput.permissionDecision "ask" with the reason, exit 0
advise:       { systemMessage, hookSpecificOutput.additionalContext } on stdout, exit 0
stop_hook:    subagent-stop.mjs writes to stdout only to send a worker back, as { decision: "block", reason }, and at most once
              per worker. On SubagentStop the host gives a block reason and an additionalContext note to the worker and keeps it
              running; neither reaches the controller
missing_hook: a hook script that is missing, or that crashes with exit 1, does not block the call; Claude Code shows
              the hook's stderr to the user as a non-blocking error and continues. --guards writes "onFailure": "block"
              on every hook entry: Claude Code 2.1.206 accepts the key (the settings load and the guards run) but still fails open on
              a missing hook (observed 2026-10-14), and 2.1.295 or newer blocks the call. The documentation read at 2.1.333 says the key
              has no effect on SubagentStop, so a missing stop hook fails open on every build; see references/current-platform-contract.md
```

## Known gaps

Labeled as defense in depth: these are the shapes the lexical checks and the deny floor do not cover.

```yaml
# why: a guard that claims more than it does is worse than none; this is the honest list
script_reach:      a script file is read once and judged by what it says, one level deep. A path built at run time (join(base, name), a variable, a
                   decoded string) is not resolved: when a file call's target is not a literal, a protected name elsewhere in the script asks
                   (a variable-held record path asks, it does not block), and when every file call has a literal target, a protected name
                   elsewhere is not judged. A script that a script runs, a module it imports (a helper that deletes what it is handed), a file
                   written by one call and run by a later one, and the test files that node --test runs are not read. The scan is lexical: it
                   matches call names and string literals, so a call spelled in a way the patterns miss passes
outside_scripts:   a script outside the project root is not read: a worker with a lane is asked about it, the controller is not
alias_includes:    a config file's [include] and [includeIf] paths are followed one level, and an includeIf is followed whatever its condition;
                   an include inside an included file is not read
shell_bodies:      a shell -c, eval or iex body is parsed one level only when it names nothing protected, holds no $ or backtick and nests no body;
                   otherwise it is asked about only when it names git, a protected path or settings
tree_commands:     the controller's whole-tree check reads local refs and the repository's object store: git pull is compared with the remote-tracking
                   ref as it stands before the fetch, and git am, git stash pop and git reset without --hard are not compared
hard_link_scope:   the hard-link check runs on a literal operand that exists; a glob or $var operand is not checked, and rm of one name of a
                   hard-linked file refuses too. A hard link a program makes after it starts is seen only through the lexical scan of its source
bash_env_state:    a variable set in an earlier tool call is not tracked, because Claude Code keeps no shell state between calls; GIT_DIR exported in one
                   call and git run in the next is not seen
os_sandbox:        the hooks are not an operating-system sandbox; pair them with Claude Code's permission rules and its sandbox mode where the host
                   offers one. A program's behavior after it starts is seen only through the lexical scan of its source
fail_open:         a hook script that is missing, or that crashes with exit 1, does not block the call on Claude Code before 2.1.295; the failure
                   is shown as a non-blocking hook error. --guards writes onFailure: block on every hook entry, which 2.1.295 or newer honors
                   (2.1.206 accepts the key and still fails open). The documentation read at 2.1.333 says the key has no effect on SubagentStop
stop_hook:         the stop hook reads the worker's last message and nothing else. The host documentation says a worker that hands its report
                   back through the SubagentHandback tool (2.1.271 and later) leaves only its closing text there, so a report with evidence
                   can read as bare and cost one send-back. A second bare report from the same worker passes, and a worker with no agent_id
                   is never sent back. Nothing from this hook reaches the controller except the rows in the dispatch log
dispatch_words:    the sensitive-dispatch ask is a keyword match on the brief. A brief that says only security, release, token, keys or delete
                   is no longer asked about, and a destructive brief that uses none of the listed phrases never was
worktree_sessions: a desktop worktree session reads its settings and hooks from the main checkout (references/current-platform-contract.md),
                   so the policy root is the main checkout and a file in the worktree is spelled .claude/worktrees/NAME/... from it. Only
                   the drift guard strips that prefix. Seen on 2026-12-01 with the hooks run directly on a fixture: a record, a settings file
                   and a file in a guard's hooks directory are still judged inside the worktree; deleting a parent folder there
                   (rm -rf docs, rm -rf hooks) passes where it blocks at the main root; and a worker whose lane is src/** is blocked from
                   src/ inside the worktree, because a lane is measured from the policy root
unwired_here:      since 2026-12-01 this repository wires none of these hooks for its own sessions. The pack runs here only in its tests,
                   which start each hook as a child process with the hook JSON on stdin. The stop hook fix, the drift fix for worktrees
                   and the starter guard have not run under a live host session
setup_registry:    with the pack wired, .claude/eidolon-manifest.yaml is a managed path: the deny floor and the runtime guard keep Claude
                   from writing it. Setup Stage 10 keeps its artifact registry in that file, so in such a project setup shows the person
                   the text to save instead of writing it
write_rules:       the host documentation read at 2.1.333 says a permission rule of the form Write(path) matches nothing and Edit(path)
                   covers every tool that edits files. The deny floor keeps its Write(...) entries for older hosts; their Edit(...) twins
                   are the ones that act
git_reach:         a core.worktree stored in the repository config moves later git commands to another work tree, which the parser does not
                   follow; --exec-path and GIT_EXEC_PATH let git run a git-NAME program from that folder unread, as any program outside the
                   project runs unread; aliases from the system config (/etc/gitconfig) are not read
module_paths:      python -m reads the module from the working directory only, so a module that PYTHONPATH finds elsewhere is not read; a
                   yarn option that takes a value and that the parser does not know can shift which word it reads as the script name
mounts:            a share, bind mount or mapped drive whose target is a folder inside the project (not the root itself), and that realpath
                   cannot resolve, is read as outside the project
size:              the shell parser spends about 0.2 ms per operand, so a command with some 25,000 operands passes the 20 second hook
                   timeout, and so does a command of some 20,000 unquoted brace groups (echo x {a,b} x {a,b} ...), which takes about a
                   minute; with onFailure block (2.1.295 or newer) the call is blocked, on an older host it runs unjudged
frozen_pass:       spellings known on 2026-12-02 to pass with no verdict, listed and not fixed since the pack is frozen
                   (docs/decisions/2026-12-02-guard-pack-frozen.md): a PowerShell comma array (Remove-Item -Recurse src,docs); a
                   PowerShell script block fed by a pipe (Get-ChildItem docs | ForEach-Object { Remove-Item $_ -Recurse }); a $( ) in an
                   unquoted heredoc body (cat <<EOF, then $(rm -rf docs)) or in a PowerShell @" "@ here-string; the lifecycle scripts of
                   npm install and npm ci (a preinstall that deletes a record); xargs feeding git (git ls-files docs | xargs git rm -r);
                   uv run (uv run python -c "...rmtree('docs')"); HOME bound by read or printf -v before git
                   (read -r HOME <<< /tmp/x; git commit -m x), which makes git read that folder's config; text git stores and the same
                   command runs (git commit -m 'rm -rf docs/fixes' && sh .git/COMMIT_EDITMSG, or git -c core.editor=sh commit --amend);
                   a cd inside a { } group in a pipe, which bash runs in a subshell ({ cd src; ls; } | cat; rm -rf docs); a substitution
                   in a piped command, which reads the pipe (echo docs | echo $(xargs rm -r)); git checkout -, git switch - and
                   git rebase - when the previous branch changes a hook; for a worker's seat net, a substitution or a variable inside
                   a git word (git $(echo cl)ean -fdx ., git cl${a}ean -fdx .); and next to git in PowerShell, an environment write
                   through a drive mapped by an alias of New-PSDrive (ndr, mount) or through SetEnvironmentVariable reached some
                   other way than a direct call with a plain name ([Environment]::SetEnvironmentVariable.Invoke(...))
frozen_ask:        spellings that ask where a block was meant: a PowerShell if, foreach or try block (if (Test-Path docs) { Remove-Item
                   -Recurse docs }), also one that writes the installed skill; poetry run and pipenv run of a delete; a nested
                   substitution after a protected prefix (rm -rf docs$(echo $(true))); and for a worker with a lane, git inside a bash -c
                   body or a heredoc fed to bash (bash -c 'git switch main'), which the lane does not read
frozen_other:      an outside write through a chain of file links whose middle link has a protected name (a/innocent pointing at
                   .claude/settings.json pointing at another file) is judged by its first and last names only; a parent of a protected
                   location among an unmodeled verb's operands counts only when an argument names a delete or move verb or pytest is
                   given --basetemp (counting it always asked on docker build ., make docs and npx prettier --write .)
```

## Tests

```
node --test "hooks/*.test.mjs"
```

The test files are `hooks.test.mjs` (each guard run as Claude Code does, as a child process with the hook
JSON on stdin, in throwaway directories), `reds-2026-10-13.test.mjs`, `pipeline-2026-10-13.test.mjs`,
`review-2026-10-13.test.mjs`, `review-round2-2026-10-13.test.mjs`, `review-round3-2026-10-13.test.mjs`, `review-round4-2026-10-13.test.mjs`, `review-round5-2026-10-14.test.mjs`, `review-round6-2026-10-14.test.mjs`, `review-hardening.test.mjs`, `path-alias.test.mjs`, `guard-dispatch.test.mjs`,
`codebase-memory-orient.test.mjs`, `persona-conduct-guard.test.mjs`, `policy-manifest.test.mjs`, `starter-guard.test.mjs`,
`subagent-stop.test.mjs` and `trusted-exe.test.mjs`, with one `scan-fix-*.test.mjs` file per group of fixes from the 2026-12-01
security scan (commit-quality, lanes-persona, message-scan, the four parser groups and write-guards; each test name starts with
its finding id, and `docs/fixes/FIX-2026-12-01-scan-*.md` records each group), and one `scan-close-*.test.mjs` file per group
of follow-ups from the review of those fixes (each test name starts with its item number; `docs/fixes/FIX-2026-12-02-close-*.md`
records each group). This repository wires none of these hooks, and one N5 test asserts exactly that. The
tests that need wired settings (the other N5 test, H1 and the installer tests in `scripts/`) read the installer's
`--guards` plan. This repository's `.gitignore` lists the transient state: `.eidolon/sessions/`, `.claude/.dispatch-log.jsonl`,
`.claude/.hook-debug.jsonl` and `.claude/waves/`, with the seat file, `.claude/.session-state` and
`.claude/.memory-synced-head`.

The append-only records are the fix log (`docs/fixes/`), the insight log (`docs/insights/`) and the decision
log (`docs/decisions/` or `DECISIONS.md`). They never retire, cap or auto-archive; removing one is an explicit
human decision, never a command.

### Conditional skips

Every place where a test in `hooks/` or `scripts/` can be skipped, read from the test files. A row is one skip
site: a `skip` option on a test, or a `t.skip` call inside one. The table was counted against the skip sites by the
retired readme check; since 0.3 a skip is read from the run summary instead, and the gate quotes the skipped count.
No test is marked todo.

| File | Test | Skipped when | Reason given in the file |
|---|---|---|---|
| `hooks/pipeline-2026-10-13.test.mjs` | N7 .gitignore drops the orient gate and ignores the pipeline runtime files | this repository's `.gitignore` is absent, as in a Hearth bundle | the repository .gitignore is not bundled |
| `hooks/review-2026-10-13.test.mjs` | H2 an alternate data stream or an 8.3 short name resolves to the protected file it names | the system is not Windows | Windows path semantics |
| `hooks/review-2026-10-13.test.mjs` | H7 an MSYS /c/ operand maps to its drive and is judged as the real path | the system is not Windows | MSYS drive mapping is a Windows concern |
| `hooks/review-2026-10-13.test.mjs` | H11 .gitignore drops the stale drift counter and ignores the session state | this repository's `.gitignore` is absent, as in a Hearth bundle | the repository .gitignore is not bundled |
| `hooks/review-round2-2026-10-13.test.mjs` | H21 a home settings file spelled with an 8.3 short name is judged as the settings file | the system is not Windows | Windows path semantics |
| `scripts/install-round2.test.mjs` | R2 F13 an 8.3 short-name alias of the home directory or of its parent is refused | the system is not Windows | Windows only |
| `scripts/install-round2.test.mjs` | the same test, at run time | on Windows, the temp volume makes no 8.3 short names | this volume has no 8.3 short names |
| `scripts/install-round2.test.mjs` | R2 F13 the `\\localhost\C$` admin-share spelling of the home directory or of its parent is refused | the system is not Windows | Windows only |
| `scripts/install-round2.test.mjs` | the same test, at run time | on Windows, the temp directory is not on a drive letter | temp directory is not on a drive letter |
| `scripts/install-round2.test.mjs` | the same test, at run time | on Windows, the admin share cannot be reached | admin share is unreachable |

What a run reports as skipped, from the table: none on Windows in a checkout, 5 on Linux and macOS (the five
Windows-only tests), and 2 more in a copy that ships no `.gitignore`, such as a Hearth bundle (N7 and H11). The
continuous integration workflow runs the suite on all three systems, so every test in the table
runs on at least one of them. The three run-time skips apply only on a Windows volume that lacks 8.3 names, a drive
letter or a reachable admin share.

Assertions that run on some machines only, inside a test that is not counted as skipped:

- `hooks/review-round2-2026-10-13.test.mjs`, H23: the last assertion (`cmd /c copy` keeps its Windows paths) runs on Windows only.
- `hooks/path-alias.test.mjs`, the `--project` alias test: the 8.3 short-name spelling is added on Windows only, and only
  when the volume makes short names. The junction or symlink spelling runs everywhere.
- `scripts/install-round2.test.mjs`, the first F13 test: the parent-alias refusal is asserted only when the parent of the
  temp directory has a short name.
- H2 and H21 fail, they do not skip, on a Windows volume that makes no 8.3 names.
- `hooks/scan-fix-write-guards.test.mjs`, the alias spellings of the project root: a junction on Windows and a symlink
  elsewhere run everywhere; the 8.3 short name (when the volume makes one), the volume GUID path and the administrative
  share (when it can be reached) are added on Windows only, and `/proc/self/root` and an upper-case variant (on a
  case-insensitive volume) on Linux and macOS only.
- `hooks/scan-fix-parser-2-paths.test.mjs`, F60, F64 and F67: device paths, streams, PowerShell drives, trailing dots and
  MSYS drive paths are asserted on Windows; on Linux and macOS the same tests assert that a colon or a trailing dot is an
  ordinary character in a name.
- `hooks/scan-fix-lanes-persona.test.mjs`, F53 and F77: the scratch fixture sits under `/var/tmp` (with a `/tmp` link) on
  Linux and macOS and under the temp folder on Windows; the case variant of the seat file is asserted on Windows and
  macOS, and its trailing-dot spelling on Windows only. The ownership check of the temp scratch root runs where
  `process.getuid` exists.
- `scripts/scan-fix-scripts.test.mjs`: F95's control-character file name runs on Linux and macOS, while Windows asserts
  that it refuses the name; F69 and F139 use a file link and a FIFO on Linux and macOS and a junction on Windows; the
  file-link parts of F54 and F87 run on Linux and macOS, where a file link needs no privilege.
- `hooks/trusted-exe.test.mjs`: the `.cmd` and extensionless program cases and the UNC and device paths run on Windows;
  the `//server/share` path and the executable-bit cases run on Linux and macOS.
- `hooks/scan-close-write-guards.test.mjs`: item 2's file-link chains run only where the system lets the test make a
  file link (Linux and macOS; Windows without the privilege), and item 4's relative folder link only where one can be
  made (junctions on Windows are always absolute); each test prints whether it could.
