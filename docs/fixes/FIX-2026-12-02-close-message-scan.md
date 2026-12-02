# FIX: the message scan read words by neither shell's spaces, missed two git notes prefixes, and its brace time

Date: 2026-12-02. Three follow-up items left by the automated security review of the 2026-12-01 scan fixes and by
the fixers' notes, all about `withoutMessage` in `hooks/lib.mjs`, which the deletion, protected-paths,
hook-integrity, runtime-integrity, commit-quality, persona-conduct and visual-evidence checks read a command through.
Test first: `hooks/scan-close-message-scan.test.mjs`. This follows FIX-2026-12-01-scan-message-scan.md; its tests
stay, and no existing test changed.

## Symptom

- Item 1 (MEDIUM): in PowerShell, `git -c core.editor=sh commit --allow-empty -m 'Remove-Item -Recurse docs/fixes'`
  followed by a space, U+0085 and `-e` hands git a separate `-e`, so git runs the message file with sh. The scan read
  U+0085 and `-e` as one word that is no flag, dropped the message, and `guard-bash.mjs` allowed the call with exit 0
  and no output. The same held for `x`, U+0085, `-e` and for `x`, NUL, `-e`. The other way round, JavaScript splits at
  U+00A0 and U+FEFF where bash does not, so `git`, U+00A0, `commit -m '...'` was read as git although bash runs a
  program of another name. The opener of the usual message heredoc, `-m "$(cat <<'EOF'`, had the same misreading: it
  still matched with U+00A0, U+FEFF, U+2028, a vertical tab or a lone CR between `$(` and `cat`, where bash runs a
  program of another name on the body, and the body was dropped.
- Item 2: the review asked that a notes command carrying `-c` or a `--re` prefix never drops its message, and named
  `git -c core.editor=sh notes add -c HEAD:file -m x`. That command already kept its message (704c20d), as did `-fc`,
  a glued `-cHEAD:file`, `--ree` and longer, before or after `-m`. `--r`, `--re` and `--re=value` dropped it.
- Item 3: at 2a6a57a, `withoutMessage` took 16.7 s on `git ` + `{a,` x 50000 + `}` x 50000 and 29.2 s on `git ` +
  `{,` x 100000 (200 KB each); the wired hook timeout is 20 s. On `echo` + ` x {a,b}` x 20000 it took 22 ms even
  there. The 20 to 33 s reported for that input is spent elsewhere in `guard-bash.mjs` (see Left open).

## Cause

- Item 1: the scan found word ends with the JavaScript whitespace class, which is neither shell's set. Bash splits
  only at a space, a tab or a newline. The PowerShell 5.1 parser on this machine splits at tab, vertical tab, form
  feed, space, NUL, U+0085, U+00A0, U+1680, U+2000 to U+200A, U+2028, U+2029, U+202F, U+205F and U+3000. The
  JavaScript class misses NUL and U+0085 and adds U+FEFF. A list of spaces would have to match every version of both
  shells. The pattern for the message heredoc's opener (`WRAPPER`) used the same class between `$(` and `cat`.
- Item 2: git resolves an abbreviated long option against the option table of the git that runs. Git 2.56 refuses
  `--r` and `--re` as ambiguous between `--reedit-message` and `--reuse-message`, but the scan cannot read which git
  will run.
- Item 3: at 2a6a57a every `{` started a new word, and at each word start the pattern that found git,
  `(?:\S*\/)?git`, read to the end of the 200 KB run without a space before giving up: quadratic. 7c68c1d replaced
  that pattern (git counts only as the first word of a simple command) and stops the scan at a `(`, `{` or `}` inside a
  command, so the scan is linear.

## Fix

- Item 1, fixed: `withoutMessage` now wraps the scan (`messageScan`) and returns the command unchanged when the text
  the scan keeps, all of it but the dropped messages, holds any character other than a tab, a line end or printable
  ASCII. `WRAPPER` now allows only a space, a tab or a newline between `$(` and `cat`, because that opener is dropped
  with the body and the check never sees it. Tests: "1: a character outside printable ASCII outside the message keeps
  every message, since PowerShell splits at U+0085 and NUL", and the control "1: a character outside printable ASCII
  only inside the quoted message still lets the message go".
- Item 2, fixed as hardening (the named command was already closed by 704c20d): `EDIT_FLAG` also matches exactly
  `--r` and `--re`, alone or followed by `=` or the `<` or `>` of a redirection. `--reu` and longer
  (`--reuse-message`, which opens no editor), the `--ref` of git notes and commit's `--reset-author` still let the
  message go. Test: "2: git notes -c, --reedit-message and its prefixes keep the message, before or after -m".
- Item 3, already fixed for `withoutMessage` by 7c68c1d; nothing changed here. Test: "3: withoutMessage reads a
  brace-heavy command of 200 KB, or ten times that, in linear time". The hook as a whole is still slow on the echo
  input, which is left open below.

What this costs: a command whose text outside its messages holds an accented letter, a typographic symbol or any
other character above U+007E (a file name with an accented letter spelled in the command, an `echo` of such text)
now has its messages read by the nets, so a message that pairs a delete verb with a protected path can block or ask
there. The same holds for a vertical tab, a form feed, NUL or another control character other than a tab or a line
end. An option spelled exactly `--r` or `--re` in a git commit, tag, merge, notes or stash command keeps the message
too.

## Verification

- Before the fix (`hooks/lib.mjs` at 81feb6f), `node --test hooks/scan-close-message-scan.test.mjs`: tests 4, pass 2,
  fail 2. Item 1 failed: all six of its `withoutMessage` cases dropped the message, and `guard-bash.mjs` allowed the
  U+0085 and NUL cases with exit 0 and no output. Item 2 failed at `--re`: 10 of its 18 commands already kept the
  message (every `-c` and `--ree` spelling) and the 8 `--r` and `--re` ones dropped it. Item 3 and the control
  passed. After the fix: tests 4, pass 4, fail 0, skipped 0.
- A review of the first commit (7e666f0) found the heredoc opener gap. At 7e666f0, `withoutMessage` dropped the body
  after `$(`, then U+00A0, U+FEFF, a vertical tab, a lone CR or U+2028, then `cat`. Those cases went into test 1,
  which failed there at the first of them. After the `WRAPPER` change all five keep the body and the guard blocks, and
  a space, a tab or a newline before `cat` still lets it go (the control asks only the scan there, since the
  runtime-integrity guard reads a command substitution's body on its own and asks when it names a record). The new
  `--re>out.txt` case was already kept at 7e666f0; it pins the redirection branch of the `EDIT_FLAG` change.
- Git 2.56.0.windows.3 in a throwaway repository, with GIT_EDITOR unset and core.editor set to a command that only
  prints a marker: the editor ran for `notes add -c` (before or after `-m`), `--ree` and `-e`, and for `notes
  append -c`. Git refused `--r` and `--re` with exit 129. `--reu`, `--reuse-message`, `-C` and `notes edit -m` ran
  no editor.
- The PowerShell 5.1.26100 parser, given `git a`, one character and `-e` for every character from U+0000 to U+FFFF
  outside the surrogates, without running anything, returned three command elements for the characters listed under
  Cause (and for the operators `&`, `(` and `{`, which the scan already treats as separators).
- `withoutMessage` time on the three inputs: 16685, 29249 and 22 ms at 2a6a57a; 0.54, 0.19 and 0.12 ms at 7c68c1d;
  0.16, 0.31 and 0.34 ms at 81feb6f. The test also runs each input at ten times the size, under a 2 s budget.
- Full suite, `node --test "hooks/*.test.mjs" "scripts/*.test.mjs"`: tests 621, pass 621, fail 0, cancelled 0,
  skipped 0. The selfcheck, audit, README, persona and agent gates print PASS.
- Everything ran on Windows 11 only, with Node 24 and Git for Windows 2.56.0; Linux and macOS were not run.
- Not checked: PowerShell 7; bash's split set (taken from its documented metacharacters, not run); whether the host's
  PowerShell tool can deliver a NUL to PowerShell at all; characters above U+FFFF (their UTF-16 halves are above
  U+007E, so the rule keeps the message for them anyway). No exploit was run in a shell; the hooks were given hook
  JSON.

## Left open

- `guard-bash.mjs` takes 61.6 s on `echo` + ` x {a,b}` x 20000 (160 KB), past the 20 s timeout. The time is in
  `shellPathFacts` in `hooks/shell-operation.mjs`, once per call: 452 ms at 1000 groups, 854 ms at 2000, 1727 ms at
  4000 and 5329 ms at 8000. Four evaluators call it (runtime-integrity, hook-integrity, deletion and protected-paths,
  1.4 to 1.5 s each at 2000 groups). A timed-out hook blocks only where the host honors `onFailure` (2.1.295 and later,
  per `references/current-platform-contract.md`) and lets the call through before that. The fix belongs in
  `hooks/shell-operation.mjs`: linear brace handling, or a budget past which it fails closed.
- Not edited, outside this brief: `hooks/README.md` should list `hooks/scan-close-message-scan.test.mjs` in its Tests
  section, and where it says when a message is read, add that a character outside printable ASCII outside the message,
  or an option spelled `--r` or `--re`, keeps it. CHANGELOG.md should note that behavior change.

## What would catch it earlier

- A table test that feeds the scan every character a shell splits words at, taken from that shell's own parser as
  done here for PowerShell, next to the opposite case, a character only JavaScript splits at.
- A timing test, at the hook's input limit, for every function a hook calls on the raw command, so a hook timeout
  shows up as a failing test and not as a field report.
