# FIX: an outside write was placed by where it lands alone, a link chain too deep to follow or a missing inode number read as outside, and the raw nets missed -nC@, ri, rd, erase and quoted names

Date: 2026-12-02. Follow-up items left by the automated security review of the 2026-12-01 scan fixes and by the fixers'
notes (FIX-2026-12-01-scan-write-guards.md, -scan-commit-quality.md, -scan-parser-1-tokenizer.md, -scan-parser-2-paths.md
and -scan-parser-3-verbs.md). Worked on top of 81feb6f, test first: `hooks/scan-close-write-guards.test.mjs`. No existing
test was changed.

## Symptom

- Item 1: `rawTarget` returned `linkedPath(path) ?? canonicalPath(path)`, so when a chain of links was too deep to follow
  it reported the path as spelled, as if that were where the write lands. A spelled-outside absolute path was already
  refused (`leadsInside` counts such a chain as inside), but a relative path placed from an event cwd that is another
  spelling of the root was not: `../nine1/x.mjs`, through nine dangling folder links into the project's `hooks/`, got no
  verdict for the controller or for a worker with no lane. Reproducing it showed the same placement through one link
  into the installed runtime (`../skill/SKILL.md`) or the actor state was silent as well: the confinement placed the
  path from the real cwd, where it is outside, and nothing looked at where it leads from the cwd as given.
- Item 2: an outside Write or Edit was judged by where it lands only. A `.claude` folder that is a link to a dotfiles
  folder, a `.git`, `docs` or `hooks` folder that is a link to an innocently named folder, a settings file that is itself
  a file link to a dotfile, and a `.git/info` reached through a link to a `.git` all passed with no verdict, though
  Claude Code and git open the spelled name and read what the write puts at the landing. `{"disableAllHooks":true}`
  written that way was silent for the controller and for a worker.
- Item 3: `GIT_DIR` left out `.git/hooks/` at any depth, so a Write of `vendor/lib/.git/hooks/pre-commit`, a nested
  repository's hook that runs on its commits, got no verdict from any guard.
- Item 4: reported as a dangling link in the chain read as outside. The code no longer does this: `linkedPath`, added in
  f2a8a96, follows each dangling link with readlink and tests where it leads.
- Item 5: `leadsInside` returned false when the root reported no inode number or could not be stat'ed, so on a file
  system that keeps no inode numbers an administrative share, a mapped drive or another spelling of the root read as
  outside, and a write through it was never judged.
- Item 6: when the tokenizer cannot parse a line, the runtime guard's raw `-n` pattern needed a cluster of letters only,
  followed by whitespace, so `git commit -nC@ && echo 'open` (git reads `-nC@` as `-n -C @`) only asked.
- Item 7: the raw delete nets of the deletion, protected-paths and hook-integrity guards, and the runtime guard's raw
  pattern for an unparseable line, named `Remove-Item` but not its PowerShell aliases `ri`, `rd` and `erase`, so
  `if ($true) { ri docs/fixes -Recurse }` asked where the same line with `Remove-Item` blocks.
- Item 8: a write to `hooks/` or `.claude/skills/eidolon/` through a construct the parser cannot place, such as the
  PowerShell script block `if ($true) { Set-Content hooks/guard-bash.mjs x }`, asks every actor, a worker included, and
  the installed runtime asks where it should block.
- Item 9: the name nets over a substitution or an inline body read it without quote removal, so
  `echo "$(g''it config core.fsmonitor x)"` and `bash -c "g''it config core.fsmonitor x"` were silent while the same
  commands spelled `git` ask.

## Cause

- Items 1 and 2: `rawTarget` gave one path, the landing, with a silent fallback in place of an unknown landing, and every
  outside check read only that path. `escapesRoot` trusted the confinement's placement from the real cwd even where the
  event cwd placed a relative path inside the root.
- Item 3: the negative lookahead for `hooks/` in `GIT_DIR` applied to every `.git`, not only the project's own.
- Item 5: the identity check treated "cannot compare" as "different".
- Items 6, 7 and 9: each raw net was written for the common spelling only.
- Item 8: `hooks/lib.mjs` defines `HOOKS_SEGMENT` and `HOOKS_GOV_FILE` without exporting them, and no guard has a raw-text
  write net for the hooks or the installed runtime.

## Fix

One line per item: status, what changed, and the test (each in `hooks/scan-close-write-guards.test.mjs`).

1. Fixed. `hooks/operation.mjs`: the new `rawTargets` returns the landing as null when a chain is too deep to follow,
   and `rawTarget` (the landing) returns that null instead of the spelled path; `outsideShape` in
   `hooks/runtime-integrity-guard.mjs` treats a null landing as protected, so the controller is asked and a worker is
   blocked (a worker with a lane hears the lane guard, which refuses a target it cannot place); `proposedFile` throws on
   a null target; `hooks/append-only-record-guard.mjs` judges a null landing as a possible record and fails closed. At
   the root cause, `escapesRoot` now says a path is not outside when any of its `rawTargets` spellings leads inside the
   root, so a relative path placed from a cwd alias into the project is refused as written for every actor (the
   eight-link chain, the installed runtime, the actor state, and a record for the record guard on its own). Test:
   `item 1: a link chain too deep to follow asks the controller and blocks a worker; a chain of eight, or a link, that
   leads into the project is refused`.
2. Fixed. `hooks/operation.mjs`: `rawTargets` gives four paths, the spelling, the spelling with its folder in real
   spelling, the whole real spelling and the landing; `outsideRoot`, `settingsTarget` and `proposedFile` treat a write as
   a settings write when any of them is shaped like a settings file, and `outsideShape` protects a write when any of them
   is shaped like a record, a settings file, a git directory, a policy manifest, a user git config file or a hooks folder.
   `hooks/append-only-record-guard.mjs` tests all of them for a path it cannot confine. Test: `item 2: an outside write is
   judged by its spelling and its real spelling as well as by where it lands`.
3. Fixed. `hooks/runtime-integrity-guard.mjs`: `GIT_DIR` keeps the `.git/hooks/` exclusion for the project's own `.git`
   only, so a nested repository's `.git/hooks/` blocks every actor like the rest of a nested `.git`, and the project's
   `.git/hooks/` still asks the controller and blocks a worker. Test: `item 3: a nested repository .git/hooks is a git
   directory; only the project .git/hooks keeps the hook verdicts`.
4. Already fixed (by f2a8a96, `linkedPath`); no change. Test: `item 4: a dangling link anywhere in the chain is followed
   to where the write lands, so it is not read as outside` (a dangling link to a dangling link, an existing link to a
   folder that holds a dangling link, a chain through both, a relative link where one can be made, and a loop).
5. Fixed. `hooks/confined-path.mjs`: `leadsInside` counts a real ancestor on the root's device as the root when either
   of them reports no inode number, and counts the path as inside when the root cannot be stat'ed, so such a path is
   refused as another spelling of the project (`ALIAS_PATH`); a path on another device is still outside. Test: `item 5: where the file
   system reports no inode numbers, an outside path on the project device cannot be told apart from it and fails
   closed` (it simulates such a file system with a preload in the hook process).
6. Fixed. `hooks/runtime-integrity-guard.mjs`: a second raw `-n` pattern takes `-n` anywhere in a short cluster before
   the first letter that takes a value (`C c F m S t U u`, the commit list of commit-quality-guard), whatever follows;
   the old pattern stays. Test: `item 6: an unparseable line with -n in a short cluster that ends in a glued value
   blocks`.
7. Fixed. `ri`, `rd` and `erase` join the raw delete net in `hooks/deletion-guard.mjs`, the destructive net in
   `hooks/protected-paths-guard.mjs`, the raw verb list in `hooks/hook-integrity-guard.mjs` and, for the F50 half, the
   runtime guard's raw pattern for an unparseable line. Test: `item 7: the PowerShell aliases ri, rd and erase count as
   deletes in the raw nets` (through guard-bash and each evaluator on its own).
8. Left open. The brief asked for a raw-text net in `hooks/protected-paths-guard.mjs` that imports `HOOKS_SEGMENT` and
   `HOOKS_GOV_FILE` from `hooks/lib.mjs` without editing it, but `lib.mjs` does not export them, so the import cannot be
   made. No test was committed, because it would fail; the reproduction is the script-block command above, run through
   `guard-bash.mjs` as PowerShell for a worker with no lane and for one with a lane (both ask).
9. Fixed. `hooks/runtime-integrity-guard.mjs`: each substitution and inline body is also read with its quotes removed
   before the name nets test it. Test: `item 9: quotes inside a substitution or an inline body are removed before the name
   nets read it`.

Interface changes other owners should know: `rawTargets` is a new export of `hooks/operation.mjs`; `rawTarget` now
returns null when a chain of links is too deep to follow (`hooks/lanes.mjs` already reads a falsy target as not scratch,
and `fold(rawTarget(j))` in `hooks/persona-conduct-guard.mjs` throws on that null on Windows and macOS, which fails
closed and is reached only for a worker after the runtime or lane guard has blocked it); and `escapesRoot` now returns
false for a relative path that leads inside the root from the event cwd, so `hooks/lanes.mjs` and `hooks/drift-guard.mjs`
then see `fileTarget` throw, after the runtime guard has already blocked the write.

## Verification

- On the unchanged code (81feb6f) the item 1, 2, 3, 5, 6, 7 and 9 tests failed at their first exploit assertion and the
  item 4 test passed. After the fix all 8 pass.
- Each part of the `operation.mjs` change was put back alone on a copy of `hooks/` and its test failed again: without the
  `escapesRoot` change at "controller, eight links into the project"; with the old fallback for a null landing at
  "controller, nine links"; without the folder-in-real-spelling path at "a settings file only in the real spelling";
  with the landing as the only path at "a settings file spelled through a folder link".
- `node --test "hooks/*.test.mjs" "scripts/*.test.mjs"`: 625 tests, 625 pass, 0 fail, 0 skipped on Windows.
  `selfcheck`, `eidolon-audit`, `hooks-readme-check`, `persona-lint` and `emit-agents --check` print PASS.
- Only Windows ran these tests here. On this machine file links and a relative folder link could be made, so item 2's
  file-link assertions and item 4's relative link ran; the continuous integration workflow runs the suite on Linux and
  macOS.

## What would catch it earlier

One table of path spellings (as given, through a cwd alias, a folder link at each level, a file link at the leaf, a link
chain of eight and of nine, a file system without inode numbers) run against one table of targets (each protected shape,
inside and outside the root), asserting that every spelling gets the verdict of the plain path. And a check that a raw
net names every alias of the verb it names, since PowerShell has several for each.

## Left open

- Item 8, above. A raw write net in `protected-paths-guard.mjs` would block, while a controller's hook edit is meant to
  ask; the owner of `lib.mjs` and `hook-integrity-guard.mjs` should choose the verdict when the export lands.
- A chain of file links at the leaf whose middle link carries the protected name (`A/innocent` to `.claude/settings.json`
  to a dotfile) is named by none of the four paths. Following each leaf link one hop at a time would name it.
- The plain shell spelling `git config core.fsmonitor x` stays silent (the shell side of F16, left to the shell parser
  and commit-quality owners), so after item 9 its substitution and inline-body spellings ask while the plain one does not.
- `ri`, `rd` and `erase` share the existing false-positive class of `rm` and `del` in the raw nets: a read-only command
  that has the word and names a protected path blocks, as `grep -n "erase" docs/fixes/FIX-1.md` now does and
  `grep -n "rm" docs/fixes/FIX-1.md` already did.
- On a file system that keeps no inode numbers, every outside write on the project's own device is now refused for every
  actor, since `confinedPath` has no ask tier.
- `hooks/README.md` is not edited here. The write-evaluator rows should say that an outside write is judged by its
  spelling, real spelling and landing, that a link chain too deep to follow asks the controller and blocks a worker, that
  a relative path from a cwd alias that leads inside is refused, that a nested `.git/hooks/` blocks, and that a missing
  inode number fails closed; the raw nets name `ri`, `rd` and `erase`; the body nets remove quotes. The list of
  assertions that run on some machines only should add item 2's file-link assertions and item 4's relative folder link.
