# FIX: the post-commit check passed a hook Git for Windows cannot run, and its test was skipped there

Date: 2026-12-01. Found when the owner asked why the suite reported one skipped test on every run. Fixed the
same day in `scripts/inspect-git-hooks.mjs`, test first: "non-file and non-executable post-commit do not pass
existence-only verification" and "Git for Windows runs a hook that starts with #! or ends in .exe, on any system
this runs on" in `scripts/inspect-git-hooks.test.mjs`.

## Symptom

On Windows every run of the suite reported 1 skipped: the subtest "a post-commit without the executable bit
fails the check". Behind the skip, `node scripts/inspect-git-hooks.mjs --check` passed any post-commit file that
existed on Windows, including one Git for Windows will not run.

## Cause

The inspector asked `accessSync(path, X_OK)`, and on Windows Node answers X_OK as it answers F_OK: any file that
exists passes. The test made a hook non-executable with `chmod 644`, which Windows ignores, so it could not fail
there and was skipped (before 0.2 it was an unannounced `if` that ran nothing on Windows). Git for Windows has
no executable bit either: it runs a hook when the name ends in `.exe` or the first two bytes are `#!`
(`is_executable` in Git's `run-command.c`).

## Fix

`runnable(file, platform)` judges as Git does: the executable bit outside Windows, and on Windows a `.exe` name
or a `#!` start. The test now runs on every system: it checks that the fixture hook passes, then makes it one
Git cannot run (on Windows it drops the `#!` line, elsewhere the executable bit) and checks that it fails. A
second test runs the Windows rule on every system through the `platform` argument, including a byte order mark
before `#!`, which hides it from Git. The conditional skips table in `hooks/README.md` loses its row.

## Verification

- `node --test scripts/inspect-git-hooks.test.mjs` on Windows: 12 tests, 12 pass, 0 skipped (before: 1 skipped).
- `node scripts/hooks-readme-check.mjs`: PASS, with the skip table at 0 sites for this file.

## What would catch it earlier

A skip whose reason is "this system cannot do X" is a question about whether the code under test is right on
that system. Asking how the real tool behaves there (here, Git for Windows) turned the skip into a test and found
a false pass.
