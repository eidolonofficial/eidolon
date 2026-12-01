# FIX: the drift guard counted every write in a git worktree as a scaffold write

Date: 2026-12-01. Recorded as a misfire in
`docs/decisions/2026-12-01-v0.2-hooks-as-examples-and-swarm-executor.md`; fixed the same day.

## Symptom

A session that worked in a git worktree under `.claude/worktrees/NAME/`, with the hooks wired from
the main checkout, hit the drift wall after nine writes of any kind. Source files counted the same
as hook, script and configuration files, so the count of consecutive scaffold writes never went
back to zero: the guard advised from the sixth write and blocked the tenth, whatever was written.

## Cause

`hooks/drift-guard.mjs` tests the path of each write, relative to the policy root, against the
`SCAFFOLD` pattern, and that pattern matches any path with a `.claude/` segment. With the policy
root at the main checkout, every path in such a worktree starts with `.claude/worktrees/NAME/`. So
`src/app.js` in the worktree was read as `.claude/worktrees/NAME/src/app.js` and counted.

## Fix

One leading `.claude/worktrees/NAME/` segment is stripped from the relative path before the
`SCAFFOLD` test, so a path in a worktree is judged from the worktree's own root. `scripts/x.mjs`,
`.github/ci.yml`, `.claude/settings.json` and `hooks/` inside the worktree still count, and a file
directly under `.claude/worktrees/` still counts as a `.claude/` file. Nothing else about the guard
changed: the thresholds, the infrastructure work profile and the actor-local counter are as before.

## Verification

`hooks/hooks.test.mjs`, the case "drift-guard: a write in a git worktree under
.claude/worktrees/NAME/ is judged by its path inside the worktree". It was red before the fix: the
first source write in the worktree came back with count 1. It is green after: ten source writes in a
worktree stay silent and leave the count at 0, five scaffold paths inside the worktree count 1 to 5
and the sixth advises, a file beside the worktrees counts, and a source write resets the count. The
older drift cases in the same file and in `hooks/review-hardening.test.mjs` still pass.

Not verified: a live session in a worktree with the pack wired. This repository no longer wires the
pack for its own sessions.
