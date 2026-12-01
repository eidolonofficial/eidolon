# FIX: a commit message span hid a command the shell runs from it

Date: 2026-12-01. Found by the sixth automated security review of the pushed 0.2 branch, on
`hooks/persona-conduct-guard.mjs`. The cause was in `withoutMessage` in `hooks/lib.mjs`, which six
guards share, so it was fixed there the same day, test first: "lib: withoutMessage keeps a message
span the shell would run a command from" and the seat cases in `hooks/hooks.test.mjs`.

## Symptom

`git commit -m "$(git clean -fdx)"` passed the worker seat rule, though the shell runs `git clean -fdx`
before git sees the message. So did `git commit -F - <<EOF` with `$(git stash -u)` in an unquoted
heredoc. The same hiding applied to every net that reads a command through `withoutMessage`: the raw
delete patterns of the deletion and protected-paths guards, the hook-integrity and runtime-integrity
nets, the visual-evidence gate and the persona anti-behavior checks.

The usual commit form, `git commit -m "$(cat <<'EOF' ... EOF)"`, was the reverse case: a double quote
inside the message ended the span early, so the rest of the message was read as the command, and a
worker's commit whose message quoted `"git stash -u"` was blocked.

## Cause

`withoutMessage` dropped every quoted span after `-m` or `--message`, and every commit heredoc body,
whatever the quoting. A double-quoted span runs `$(...)` and backticks, and so does a heredoc whose
delimiter is not quoted. The span pattern also stopped at the first matching quote, which inside the
usual `$(cat <<'EOF' ... EOF)` wrapper can be a quote in the message text.

## Fix

A span is dropped only when the shell runs nothing inside it: a single-quoted span, a double-quoted
span with no `$` and no backtick, the whole `-m "$(cat <<'EOF' ... EOF)"` wrapper (read to its closing
delimiter line, so a quote in the text no longer ends it), or a commit heredoc with a quoted
delimiter. Any other span stays in the text the nets read. A message with a `$` that runs nothing, such
as `-m "costs \$5"`, is now read too; that can block or ask where it did not before, which is the
direction this record accepts.

## Verification

- On the code at 1bf5209 (before), a worker's `git commit -m "$(git clean -fdx)"`, the unquoted
  heredoc with `$(git stash -u)` and an absolute pathspec glob were allowed, and the usual heredoc
  commit with a quoted sweep in its message was blocked; after, the first three block and the last
  passes.
- `node --test hooks/hooks.test.mjs hooks/persona-conduct-guard.test.mjs hooks/review-hardening.test.mjs`:
  93 tests, 93 pass. The full suite, `node --test "hooks/*.test.mjs" "scripts/*.test.mjs"` on a frozen
  copy: 515 tests, 514 pass, 0 fail, 1 named skip. The selfcheck, audit, README, persona and agent
  gates pass.
- `withoutMessage` on 100,000-character inputs built to make its patterns backtrack takes at most
  333 ms (34 ms before), under the 20-second hook timeout.

## What would catch it earlier

A test that feeds each net a command whose dangerous part sits inside a message span, in each quoting
the shell treats differently, next to the test that a plain message naming the same words passes.

## Addendum: the wrapper's opening line and end, and two heredocs on one line

Added on 2026-12-01, after a seventh automated security review of the pushed branch. On the code at
a31fbce, `withoutMessage` still dropped three spans the shell runs a command from; each is now kept,
with a case in "lib: withoutMessage keeps a message span the shell would run a command from":

- `-m "$(cat <<'EOF' ; git clean -fdx` with a body: text after the delimiter on the opening line runs.
  The wrapper now goes only when that line holds nothing after the delimiter.
- A body with a second delimiter line: the shell ends the body at the first one and runs what
  follows it. The wrapper now goes only when `)"` follows the first delimiter line directly, found by
  a walk over the command instead of one lazy pattern that could reach a later delimiter line.
- `git commit -F - <<A <<'B'`: the shell reads both bodies in turn and expands the first, while the
  pattern looked only at the last, quoted, delimiter. A commit heredoc body now goes only when its line
  opens one heredoc.

A delimiter line with spaces around it ends a body here though the shell would read on; that only
leaves more text for the nets to read. On the 100,000-character inputs above, `withoutMessage` now
takes at most 201 ms.
