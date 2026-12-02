# FIX: on macOS a process substitution operand made the runtime guard answer with its internal-error block

Date: 2026-12-02

## Symptom

CI on macOS failed one test at `c07521b`: `F1 an unquoted $( ) or backtick stays inside its word` in
`hooks/scan-fix-parser-1-tokenizer.test.mjs`, case `rm -rf <(true) docs`. The command was still blocked, but by
`RUNTIME INTEGRITY GUARD ... Unable to validate this managed file or shell operation`, not by the deletion guard the test
expects. Linux and Windows passed.

## Cause

The parser reads a process substitution as the path bash passes, `/dev/fd/63`. The runtime guard's shell hard-link check
stats every written or deleted operand and treats only `ENOENT` and `ENOTDIR` as "no file there". On macOS a `/dev/fd/N`
that is not open stats as `EBADF`, so the check rethrew it and the guard's catch-all block answered first.

## Fix

`hooks/runtime-integrity-guard.mjs`: the shell hard-link check treats `EBADF` like `ENOENT`. Any other stat error still
fails closed.

## Verification

- On Windows the full suite passes after the change (the count is in the commit's CI and the release notes). The macOS
  case runs in CI (`compatibility (macos-latest)`), where it failed before; this machine cannot run it.

## What would catch it earlier

Run the suite on every system CI covers before tagging, which the release runbook requires; this one was caught there.
