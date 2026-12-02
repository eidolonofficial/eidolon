# FIX: the write guards missed .git, other spellings of the project root, a worker with no lane, risky settings keys, MultiEdit, NotebookEdit and .claude/hooks

Date: 2026-12-01. Found by a Claude Security scan of the 0.2 branch at 9f44eda (findings F16, F42, F46, F49, F79,
F80, F84, F91 and F94, each upheld by an independent verifier panel). Fixed the same day on top of 2a6a57a, test
first: `hooks/scan-fix-write-guards.test.mjs`. No existing test was changed.

## Symptom

- F16: a Write or Edit of the project's own `.git/config`, or of any other file under `.git/` except `.git/hooks/`,
  passed every write check, though the shell blocks the same write as an authority change. A `core.hooksPath` written
  there turns the git hooks off, and a `core.fsmonitor` command runs on the next plain `git status`.
- F42, F49, F80, F94: a path that leads into the project under another name counted as outside the root: a junction
  or symlink outside the root that points into it, an 8.3 short name of the root or a parent, a `\\?\Volume{GUID}\`
  path, an administrative share such as `\\localhost\C$\`, `/proc/self/root/...` on Linux, or a case variant on a
  case-insensitive volume. Such a write skipped the managed-path block, the hard-link check, the hook-file check, the
  append-only check and the drift count. A worker with no lane got no verdict at all, so it could replace a guard hook
  or rewrite a record, and the controller got an ask where the same write by its own path blocks.
- F46: for a Write or Edit outside the root, `outsideShape` returned nothing for any worker on the premise that the
  lane guard blocks it. A worker with no entry in `.claude/agent-scopes.json`, or with no `agent_type`, has no lane, so
  it could write `~/.gitconfig`, another repository's `.git/config` or its records with no verdict from any guard.
- F79: the settings guard judged only `disableAllHooks`, a dropped managed handler and a dropped deny rule. A settings
  write that kept every managed handler could still add `env.NODE_OPTIONS` or `env.PATH` (every hook process exits
  before it judges anything), a new hook entry, a `statusLine` or `apiKeyHelper` command, a permission mode or an
  allow rule, and it passed.
- F84 (the hook half): the write suite judged only `Write` and `Edit`. A `MultiEdit` or `NotebookEdit` that reached
  `guard-write.mjs` got no verdict from the lane, append-only, settings, hook-file or drift checks, so a worker could
  edit a notebook outside its lane, and a MultiEdit could rewrite a record or drop the settings wiring.
- F91: `writesHookFile` counted `hooks/`, `.git/hooks/` and a folder named hooks that holds a wired guard. A project's
  own guard at `.claude/hooks/NAME.mjs`, where references/hook-generation.md puts it and the host runs it on every
  matched call, was not a hook file for Write or Edit, so a worker could replace it; the shell already treats it as one.

## Cause

- `confinedPath` decided "Path escapes project" by comparing the spelling with the root, before it resolved the real
  path, and only the one `--project` or cwd alias was mapped. `escapesRoot` reads that error as "outside", and every
  in-root check returns early for an outside path.
- The managed-path list of the runtime guard leaves out `.git`, and no other write check looks at it.
- The worker shortcut in `outsideShape` rested on the lane guard, which gives no lane to a worker without an entry.
- The settings guard compared the managed wiring and the deny rules, never the rest of the proposed object.
- `normalizeEvent` mapped the shell tools only, and every write evaluator gates on the tool name `Write` or `Edit`.
- The in-root list of `writesHookFile` had no `.claude/hooks/`.

## Fix

- `hooks/confined-path.mjs` (F42, F49, F80, F94): when the spelling escapes the root, `leadsInside` asks whether the
  path still leads inside it: its real spelling (`canonicalPath`) is inside, or one of its real ancestors is the root
  directory by device and inode (an administrative share, a drive mapped to one, a bind mount, a case variant). Then
  `confinedPath` throws the new exported message `ALIAS_PATH` in place of "Path escapes project". `escapesRoot` is
  unchanged and does not read that message as outside, so such a path is refused for every actor, as a symlink inside
  the root already is, and never let through as outside. `canonicalPath` and `confinedPath` keep their exports and
  meaning.
- `hooks/runtime-integrity-guard.mjs`: an `ALIAS_PATH` failure blocks with a message that says to use the path inside
  the project (F42, F49, F94). `GIT_DIR` blocks a Write or Edit of a `.git` directory or `.git` file at any depth (F16);
  `.git/hooks/` is left to the hook-file check, which still asks the controller and blocks a worker. `outsideShape`
  now judges workers (F46): the controller is asked as before, and a worker is blocked, unless its lane guard already
  blocks the write, in which case the lane guard speaks (so test O1 keeps its label). A worker whose lane lets it write
  scratch under a temp folder is also blocked for a protected shape, judged by the real path, so a `/tmp` link to the
  home folder cannot reach `~/.gitconfig`. A tool the write suite cannot model blocks a worker (F84).
- `hooks/append-only-record-guard.mjs` (F80, F84): a path that cannot be confined is tested by its spelling and by the
  real path it leads to, so the guard run on its own blocks a record reached through a link to `docs/` as well. A
  NotebookEdit of an existing record blocks, because its new bytes cannot be shown to be an append.
- `hooks/settings-integrity-guard.mjs` (F79): the whole proposed object is compared with the current file (with `{}`
  for a new file). A change to any key outside a short list of keys that run nothing (`$schema`, `model`,
  `effortLevel`, `maxEffortLevel`, `alwaysThinkingEnabled`, `theme`, `language`, `verbose`, `spinnerTipsEnabled`,
  `includeCoAuthoredBy`, `cleanupPeriodDays`, `disableAllHooks`) asks the controller and blocks a worker; `hooks`
  counts as changed when its structure differs, and `permissions` when anything other than an added deny rule
  differs. `disableAllHooks` and the existing wiring checks still block first. Only plain key names reach the message,
  so a crafted key cannot write text into the person's prompt.
- `hooks/operation.mjs` (F84): `normalizeEvent` maps `MultiEdit` and `NotebookEdit` to `Edit`, keeps the name in
  `original_tool_name`, takes a NotebookEdit's `notebook_path` as `file_path` (and drops `path`), and puts the new text
  in `new_string` (the edits' new strings, or `new_source`) where a content check reads an Edit's. `proposedFile`
  applies a MultiEdit's edits in order under the rules of an Edit, and gives `after: null` for a NotebookEdit without
  reading the notebook, since the host serializes it. Every write evaluator, the lane guard and the persona check
  included, then judges these tools by their path.
- `hooks/hook-integrity-guard.mjs` (F91): `writesHookFile` counts `.claude/hooks/` with `hooks/` and `.git/hooks/`.

## Verification

- `hooks/scan-fix-write-guards.test.mjs`: 6 tests, run through `guard-write.mjs` (and the append-only guard on its
  own). On the unchanged code all 6 failed at their first exploit assertion; after the fix all 6 pass. On this Windows
  machine the alias test ran the junction, 8.3 short name, volume GUID and administrative share spellings; the link
  spelling runs on every system, `/proc/self/root` on Linux and a case variant on a case-insensitive POSIX volume.
- `node --test "hooks/*.test.mjs" "scripts/*.test.mjs"`: 527 tests, 527 pass, 0 fail, 0 skipped on Windows.
- `selfcheck`, `eidolon-audit`, `hooks-readme-check`, `persona-lint` and `emit-agents --check` print PASS.

## What would catch it earlier

A table test that sends each protected path through every spelling of the root and every file tool, and asserts the
same verdict as the plain path. The new test file does this for the spellings this system can make. The general rule:
decide inside or outside by where a path leads, not by how it is written.

## Left open

- A share, bind mount or mapped drive whose target is a folder inside the project, not the root, and which the OS
  cannot resolve to its real path (for example `net share` of a subfolder, which needs administrator rights), is
  still read as outside the root.
- The installer half of F84 (the `MultiEdit|NotebookEdit` matcher on the PreToolUse and PostToolUse entries, and
  their README wiring rows) belongs to another change. Until it lands, the host does not send those tools to the hooks.
- The shell suite passes `git config core.fsmonitor <command>` and `git config core.sshCommand <command>`, the shell
  spelling of the F16 attack; the shell parser and the commit-quality guard are outside this change.
- `hooks/README.md` still describes the old verdicts in the write evaluator table (the settings guard now also asks,
  the runtime guard blocks `.git` and an alias spelling, a worker's outside-root write to a protected shape blocks,
  `.claude/hooks/` is a hook folder) and does not list the new test file; it is outside this change.

## Addendum: a link whose target is not there yet

Added on 2026-12-01, after a review of commit cb8ee25. `canonicalPath` keeps the absent tail of a path as written,
and `existsSync` follows links, so a link outside the root whose target inside it does not exist yet (a link in the
temp folder pointing at `<root>/.claude/settings.local.json`) still read as outside the root: the controller and a
worker with no lane got no verdict, and the write through the link created the file in the project. Outside the root
the same shape hid a protected target, an innocent file name linked to a `.gitconfig` that is not there yet.

The new `linkedPath` in `hooks/confined-path.mjs` follows such a link to where the write lands, up to eight links (a
deeper chain counts as inside the root, so it is refused). `leadsInside` and `rawTarget` use it; `canonicalPath`, which
the shell parser imports, is unchanged. `hooks/scan-fix-write-guards.test.mjs` now covers a folder link (a junction on
Windows, which needs no privilege), a file link into the project and a file link to an outside git config; the two
file-link cases run where the system lets the test make a file link, and this Windows machine does. The folder-link and
git-config assertions failed with `linkedPath` switched off and pass with it; the file link into the project was shown
silent on cb8ee25 by a probe through `guard-write.mjs`. Suite after the change: 527 tests, 527 pass, 0 fail, 0 skipped,
and the five gates print PASS.

Only Windows ran these tests here. The `/proc/self/root` and case-variant spellings and the POSIX branches of the new
tests were not run on this machine; the continuous integration workflow runs the suite on Linux and macOS.
