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

## Addendum: a -m inside another string is not a message

Added on 2026-12-01, after an eighth automated security review of the pushed branch. The patterns
found a message flag wherever its text appeared, whatever the quotes around it, so a `-m "` inside
another string, after a comment, or behind an escape began a span that hid a command the shell runs:
`git commit -m "a" "x -m "; git clean -fdx; echo "y"`, `echo ' -m "' ; git clean -fdx ; echo '"'`,
a `#` or PowerShell `<# #>` comment, PowerShell's `--%`, a bash `$'...'` quote, and a heredoc line with
spaces around the delimiter, which the shell does not take as the end. These predate the branch: on
the code at 31db461, eight of nine such cases hid the command.

`withoutMessage` is now one scan over the command that reads quotes as bash and PowerShell both read
them. It drops the quoted argument of `-m` or `--message` only in a git commit, tag, merge, notes or
stash command, and only when the argument is one literal: single quotes, double quotes with no `$`,
backslash or backtick, the usual `-m "$(cat <<'EOF' ... EOF)"` form, or a git commit's heredoc with a
quoted delimiter, whose body ends at the first line that is exactly the delimiter. At the first
construct the two shells could read differently or that can run a command (a backslash, a backtick,
`$(`, `${`, `$'`, `$"`, `#`, `%`, a PowerShell here-string, any other heredoc, a quote left open), it
stops and keeps the rest as written. A command holding a typographic quote (U+2018 to U+201E), which
PowerShell reads as a quote and bash does not, keeps all its messages; a probe of the new scan found
that case, which hid the command on the code at 31db461 too. Each case is in "lib: withoutMessage
reads quotes as the shell does, and keeps the rest where it cannot" in `hooks/hooks.test.mjs`.

What this costs: a message in a command that is not git, or after any of those constructs, or with a
`$` or a backslash in double quotes, is read by the nets, and can block or ask where it did not. On
100,000-character inputs built to make it slow, the scan takes at most 13 ms.

## Addendum: a delimiter glued to more text, and git's subcommand position

Added on 2026-12-01, from a review of the scan above before the ninth automated round. Two more
spans the scan dropped though the shell runs a command from them, each hidden on the code at 387697e
and kept after, with a case in the same tests:

- `<<'EOF'x` has the delimiter `EOFx`: the shell joins the quoted part and the rest of the word. The
  scan took `EOF`, ended the body at an `EOF` line, and then read the rest of the body as commands, so
  a `-m "` there opened a span over a command the shell runs after the real delimiter line. A quoted
  delimiter now counts only when the word ends at its closing quote; any other heredoc ends the scan.
- A message flag counted in any git command where `commit`, `tag`, `merge`, `notes` or `stash`
  appeared as a later word, so `git -C commit checkout -m '*'`, a checkout in a folder named commit,
  lost its `'*'` pathspec. The subcommand is now the first word after git that is not a global option
  or the value of one (`-C`, `-c`, `--git-dir`, `--work-tree`, `--namespace`, `--super-prefix`,
  `--config-env`, `--attr-source`).

## Addendum: an option word the scan cannot read

Added on 2026-12-01, after a ninth automated security review of the pushed branch. `git -'C' commit
checkout -m '*'` is `git -C commit checkout` to the shell, but the scan did not know `-'C'` as an
option that takes a value, so it took `commit` for the subcommand and dropped the `'*'` pathspec, which
the worker seat rule then did not see (allowed on the code at ec292ad, blocked after). An option word
after git that is neither a global option with a separate value nor a known flag (`-p`, `--no-pager`,
`--bare`, the `--x=value` forms and the like) now leaves the subcommand unknown, and no message is
dropped from that command.

## Addendum: a redirection glued to an option word

Added on 2026-12-01, after a tenth automated security review. In `git --git-dir=x> commit checkout -m
'*'` the shell reads `> commit` as a redirection and runs a checkout, but the scan read `x>` as the
option's value and took `commit` for the subcommand, so it dropped the `'*'` pathspec (allowed on the
code at 674fe3f, blocked after); `git -C x> commit` did the same through an option's separate value.
Every word up to the subcommand is now read only when it is plain path characters (letters, digits,
`. / : = + , - _`); any other word ends the search, and no message is dropped from that command.
