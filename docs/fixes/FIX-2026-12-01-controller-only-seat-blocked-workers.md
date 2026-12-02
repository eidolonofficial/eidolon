# FIX: a controller-only seat in the main session hard-stopped every worker

Date: 2026-12-01. Found by an independent review of the 0.2 guard pack, which reproduced it with real
hook runs. Fixed the same day in `hooks/persona-conduct-guard.mjs`.

## Symptom

With the guard pack wired and the main session seated as fable-conductor, whose title carries
[CONTROLLER-ONLY], every dispatched worker was hard-stopped. A worker's Bash or Write call came back
with exit 2 and "PERSONA CONDUCT GUARD [HARD STOP - controller state retained]: A dispatched worker
cannot act under a controller-only persona". The documented flow, seat fable-conductor in the main
session and then dispatch workers, could not run under the pack. A main session seated as the
Expediter did the same to its workers in 0.1; 0.2 widened the lock to every title tagged
[CONTROLLER-ONLY].

## Cause

`evalPersonaConduct` reads the actor's own seat, `persona.json` in the actor's folder under
`.eidolon/sessions/`, and falls back to the shared `.claude/active-persona.json` when the actor has
none. `evaluateSeat` then applied the controller-only lock to any worker whose seat was
controller-only, without asking whose seat it was. Nothing writes a scoped seat for a worker:
`references/conductor-standard.md` says a worker never writes a seat file, and the deny floor blocks
`.eidolon/sessions/**`. So every worker fell back to the shared seat, was read as holding the
controller's own persona, and was stopped on its first call.

## Fix

The lock is about a worker holding the controller seat itself. `evalPersonaConduct` now tells
`evaluateSeat` whether the seat it read is the actor's own (`ctx.ownSeat`), and the hard stop for the
Expediter or a [CONTROLLER-ONLY] title applies to a worker only when that seat is its own. A worker
that falls back to the shared seat is judged by that seat's declared anti-behaviors exactly as a
worker under any other shared seat is: the anchor gate and the detectors still apply, so a non-lease
force push still asks under irreversible-without-safety-net and moving the hooks folder still blocks
under disable-or-route-around-hook.

This loosens the guard on purpose and in the open. What stays:

- A worker whose own scoped seat is controller-only is hard-stopped on any call, before the
  seat-repair carve-out, and no seat is changed.
- A worker's Write or Edit of the shared seat file is still blocked.
- The main session is unchanged.
- A direct caller of `evaluateSeat` that passes only `{ isSubagent: true }` still gets the lock.

One protection went with the blanket stop, and the same change puts it back for every seat. Under a
controller-only shared seat, a worker's shell command that deleted or rewrote
`.claude/active-persona.json` was stopped only because every call was; under any other shared seat it
was never stopped. The worker seat-file rule now covers the shell route as well as Write and Edit, with
or without a seat file. From the parsed command (`shellPathFacts` in `hooks/shell-operation.mjs`) it
blocks a write, move, delete or link of the seat file, a change to the `.claude` folder other than
making it, and a write or delete of a glob directly under that folder. A second independent review
found 23 spellings the parser cannot place (a redirection glued to a word, a Windows name with a
trailing dot, input piped into `Remove-Item`, a .NET call, `curl -o`, a `cd` alias), so a lexical net
backs the parsed check: a worker's command that names the seat file and is not one plain read (`cat`,
`grep`, `Get-Content`, `git diff` and the like, with no pipe or redirection) blocks too. The net also
blocks a copy of the seat, a script that reads it and a commit message that names it, which a worker
does not need, and a worker copying a file into `.claude`. A script, a variable or a pipeline that
selects the file without naming it (`Get-ChildItem .claude | Remove-Item`) is still not seen. On the
third review's 140-case corpus: 1 silent miss (that pipeline), 5 misses that another guard in the suite
asks about or blocks (`tar -x`, `unzip`, `git clean -fdx`, `git stash -u`, `Expand-Archive`), 13 false
blocks, all for a worker, and the main session never hit. The
main session may still seat and unseat by shell.

An independent review first reported a second loss: that the seat's detectors read only the Bash tool,
so a worker's PowerShell commands went unchecked. That was wrong. `runHook` passes every event through
`normalizeEvent` (`hooks/operation.mjs`), which turns a PowerShell call into a `Bash` call with a shell
language before any evaluator runs, so the detectors read PowerShell commands for every actor, before
and after this change. The real gap is a spelling: `Remove-Item -Recurse -Force build` is not in the
irreversible pattern under either tool, for any actor. It predates this change.

The block message now says the stop is for a controller-only persona seated as the worker's own.
`references/personas/fable-conductor.md` said the guard did not recognize the persona's id or its
mark, while the code honored the mark; it now says what the guard does. The persona-conduct section of
`hooks/README.md` says the same.

## Verification

- `hooks/hooks.test.mjs`, four end-to-end cases that run the hook against real seat files under a
  shared seat shaped like fable-conductor (the [CONTROLLER-ONLY] title, an anchor, floor
  anti-behaviors). A worker with no scoped seat running `npm test` is allowed, and its Write to the
  shared seat is blocked. The same worker's non-lease force push of main asks under
  irreversible-without-safety-net, the answer the main session gets under the same seat, and its
  `mv hooks hooks-bak` blocks. A worker whose own scoped seat is controller-only is hard-stopped and
  both seats stay as they were, while a second worker with no seat of its own is allowed. The main
  session is allowed. The first two cases were red before the fix with the hard stop quoted above;
  the last two were green before and after. The old case that asserted the hard stop for a worker
  under the shared tagged seat is rewritten to the new truth.
- `hooks/persona-conduct-guard.test.mjs`, two unit cases on `evaluateSeat`. With `ownSeat: false` a
  controller-only seat is judged by its lines: allowed, an anti-behavior, or no anchor. That case was
  red before the fix. With `ownSeat: true`, or with no `ownSeat`, the lock holds for the tagged seat
  and both Expediter seats.
- A probe of the wired Bash dispatcher, `hooks/guard-bash.mjs`, with the full fable-conductor
  anti-behavior lists in the shared seat and no scoped seat: a worker's `npm test` exited 2 with the
  hard stop before the fix and exits 0 after; the main session exits 0 both times.
- `hooks/hooks.test.mjs`, "a worker cannot change the shared seat by a shell command, under any seat
  or none", for the shell route: a worker's `rm`, redirect, `mv`, `cp`, `sed -i`, `git checkout --`,
  `tee`, `cd .claude && rm`, `rm -rf .claude` and `cp -r` into `.claude`, a PowerShell `Remove-Item`
  and `Set-Content` of the seat, and the second review's spellings (a glob, a glued redirection, a
  trailing dot, `[IO.File]::Delete`, `curl -o`, `Push-Location` then `Remove-Item`), each block with
  the seat-file message, under the tagged seat, under an ordinary seat and with no seat file; a
  worker's `cat`, `grep` and `git diff` of the seat, a write to another file under `.claude`,
  `mkdir -p .claude`, `New-Item -ItemType Directory .claude`, `git checkout .` and `npm test` pass; the
  main session may seat and unseat by shell. It was red before the rule (a worker's shell delete exited
  0), and red again before the net (the glob and glued forms exited 0), and is green after.
- R08 in `hooks/review-hardening.test.mjs` encoded the old stop for a worker under a shared Expediter
  seat. It is rewritten to the new truth: that worker's write of `app.js` is allowed; its Write of the
  seat and its shell `rm` of the seat each block with the seat-file message; a worker whose own scoped
  seat is the Expediter is hard-stopped; both seats stay as they were.

Not verified: a live session with the pack wired. This repository no longer wires the pack for its
own sessions, so the fixed hook has not run under a host.

## What would catch it earlier

A guard that falls back to shared state gets an end-to-end test of the documented flow it sits in,
here a controller seats its persona and then a worker with no state of its own acts, and not only
tests of the one actor it is meant to stop. Every lock test passed a seat straight to `evaluateSeat`
with `isSubagent: true`, and the one end-to-end case put the controller's seat in the shared file and
asserted the stop, so the normal path was tested as the thing to stop.

## Addendum: a plain read takes no flag, and a sweep of the tree counts

Added later on 2026-12-01, after an automated security review of the pushed branch. Two gaps in the
worker seat-file rule as recorded above:

- The lexical net let a "plain read" carry flags, and a flag can turn a read into a write or a run:
  `git diff --output=.claude/active-persona.json` overwrites the seat, and
  `rg --pre rm x .claude/active-persona.json` runs `rm` on it. A plain read now takes operands only,
  with no flag (a bare `--` excepted, since it only ends the options).
- A sweep of the whole tree reaches the seat: `git checkout .` and `git restore .` (the parser reports a
  delete of the project root), and `git clean` and `git stash -u` or `-a`, which the parser does not
  place. A worker's command of either kind now blocks with the seat-file message. Before, other guards
  in the pack asked about `git clean` and `git stash -u`, and nothing stopped the other two.

Verification: `hooks/hooks.test.mjs`, "a worker cannot change the shared seat by a shell command, under
any seat or none", now also blocks `git diff --output=`, `git log --output`, `rg --pre`, a flagged
`grep`, `git checkout .`, `git restore .`, `git clean -fdx`, `git stash -u` and
`git stash push --include-untracked`, and lets `git diff -- <seat>`, `git status`, `git stash list`,
`git checkout -- src/a.js` and `rm *.tmp` through; it was red before these changes and is green after.
On the third review's 140-case corpus, re-run on this code: 1 silent miss (a pipeline that selects the
file without naming it), 3 misses that another guard asks about or blocks (`tar -x`, `unzip`,
`Expand-Archive`), 15 false blocks, all for a worker (a discard of the whole tree among them, by
design), and the main session never hit.

## Addendum: quoted flags, more sweeps, pathspecs

Added later on 2026-12-01, after a second automated security review of the pushed branch. Three more
gaps, each closed with a test in the same `hooks/hooks.test.mjs` case:

- A quote, a backslash or a brace in front of a flag is removed or expanded by the shell before the
  program reads it, so `git diff "--output=.claude/active-persona.json"`, `\--output=...` and
  `{--output=...,x}` passed the no-flag plain read. A plain-read operand now starts with a letter, a
  digit or one of `._/:@%+=,~` and holds no quote, backslash, brace, glob character, `$` or backtick.
  In PowerShell a backslash is read as a path separator, so `Get-Content .claude\active-persona.json`
  is still a plain read.
- `git add -A` followed by a plain `git stash` or `git reset --hard` takes an untracked seat file too,
  and bundled options such as `-ku` hid the `-u`. Any `git stash` but `list` and `show`, and a hard,
  merge or keep reset, now count as a sweep.
- A git pathspec glob at the root (`'*'`, `'*.json'`) matches across folders, and `:/` names the whole
  tree. A git glob delete at the root, and the `:/` pathspec (a delete of the root), now count as a
  sweep; a shell glob at the root (`rm *.tmp`) does not, since it neither crosses folders nor matches
  a dot folder.

On the 140-case seat corpus, re-run on this code: 1 silent miss, 3 misses another guard asks about,
14 false blocks, all for a worker, and the main session never hit. Each review of this rule has found
more spellings; it is a lexical net in front of the parser, and the pack says so (`hooks/README.md`).

## Addendum: abbreviated options, magic pathspecs, globs without --

Added later on 2026-12-01, after a third automated security review of the pushed branch. Three more
gaps, each closed with a test in the same `hooks/hooks.test.mjs` case:

- git takes an unambiguous abbreviation of a long option, so `git reset --ha` passed for `--hard`. The
  abbreviations of `--hard`, `--merge` and `--keep` now count, and so do a forced `git checkout`
  (`-f`, `--force`), `git switch --discard-changes` and `git read-tree -u`.
- A magic pathspec (`:/`, `:(top)`) names the top of the tree whatever the folder the command runs in,
  so `cd sub && git checkout :/` and `git -C sub checkout ':(top)'` escaped the check of a delete of
  the project root. A git checkout, restore, rm, stash, reset or add with a magic pathspec now counts.
- A pathspec glob without `--` (`git checkout '*'`) was not reported as a path by the parser. Each git
  pathspec glob is now matched against the seat file's path the way git matches it, with `*` crossing
  folders, with or without `--`; one that can match counts. This replaces the earlier rule that counted
  every git glob delete at the root, so `git checkout -- '*.log'` passes, while `'*'`, `'*.json'` and
  `'*persona*'` count.

The new patterns run in under a millisecond on 100,000-character inputs. On the 140-case seat corpus,
re-run on this code, the numbers are unchanged: 1 silent miss, 3 misses another guard asks about,
14 false blocks, all for a worker, and the main session never hit.

## Addendum: a pathspec the check cannot read fails closed

Added on 2026-12-02, after a fourth automated security review of the pushed branch. The pathspec check
split a command on whitespace and stripped quotes only at the ends of a word, so a quote inside a word
(`*'.json'`, which the shell turns into `*.json`), an escaped glob and a variable changed the pathspec
git would read, and `--pathspec-from-file` hid the pathspecs entirely. Instead of modelling shell
quoting, the check now fails closed: on a git checkout, restore, rm, stash, reset or add, a word with a
quote inside it or at one end only, a backslash, `$` or a backtick, and `--pathspec-from-file` or
`--pathspec-file-nul`, count as reaching the seat. A word quoted whole, such as `'*.log'`, is still
read as its content. The cases are in the same `hooks/hooks.test.mjs` test, red before and green after;
the 140-case seat corpus numbers are unchanged.

## Addendum: unread spellings of git and its pathspecs, and a glob match that backtracked

Added on 2026-12-01, after a fifth automated security review of the pushed branch and a probe of the
same code that followed it. (The addendum above says 2026-12-02; it was written on 2026-12-01, and
commit fcdb27d carries that date.) Each case below is in the same `hooks/hooks.test.mjs` test. On the
code at fcdb27d, 17 of the new blocked cases were allowed, two of the new allowed cases were blocked,
and one ran past a 15-second limit.

- `--pathspec-from-file` was caught only as written. Git takes it quoted
  (`'--pathspec-from-file=list.txt'`) and abbreviated (`--pathspec-f`), so a word that starts with
  `--pat` once its quotes are removed now counts.
- The shell changes a word before git reads it in more ways than the fourth round listed. A brace
  expansion (a comma or `..` inside braces, as in `{*.json,x}`), a leading `~`, a parenthesis (a bash
  extglob such as `@(.claude)/*`, or a PowerShell subexpression such as `(Get-ChildItem .claude)`), a
  `%` (PowerShell's `--%` passes `%NAME%` on to be expanded) and a PowerShell splat (`@files`) now count
  as a pathspec the check cannot read. Braces with no comma or `..` inside are a revision
  (`stash@{0}`, `HEAD@{1}`, `@{-1}`) and pass.
- git was found only after a separator. It is now also found after a path (`/usr/bin/git`,
  `C:\Program Files\Git\cmd\git.exe`) or a quote (`"git"`), and the git patterns and the lexical net
  also read the command with its quotes removed, and with a bash backslash or a PowerShell backtick
  removed, so `g""it clean`, `git 'stash'` and `active-pers''ona.json` are seen. A git run through a
  shell function, an alias or a script is still not seen, and `hooks/README.md` says so.
- `git clean` and `git stash` counted wherever the word began, so `git add clean.sh` and
  `git stash show stash@{0}` were blocked for a worker. They now count only as whole words.
- A pathspec glob was matched by a regular expression built from it, and a pattern of many stars that
  cannot match the seat backtracked: 10 stars took 5.6 seconds and 40 ran past 15. The match is now a
  two-pointer walk that stays linear in the pattern (`globMatches`, with a timed unit test in
  `hooks/persona-conduct-guard.test.mjs`). A bracket expression such as `[!x]` or `[[:punct:]]` is read
  as `*`, which matches at least what it does; the regular expression had read `[!x]` as "`!` or `x`",
  so `'[!x]claude/*'` passed. `.` and `..` in a pathspec now resolve as git resolves them.

On 100,000-character commands built to make these patterns backtrack (brackets, stars, braces,
quotes, `../`), the check answers in under a second. A command with about 25,000 operands spends about
20 seconds in the shared shell parser (`hooks/shell-operation.mjs`), before and after this change; the
installer wires each hook with a 20-second timeout and `onFailure: 'block'`, so such a command is
blocked, not passed. That parser cost is a known limit, not fixed here.

On the 140-case seat corpus, re-run on this code, the numbers are unchanged: 1 silent miss, 3 misses
another guard asks about, 14 false blocks, all for a worker, and the main session never hit. This rule
is still a lexical net in front of the parser, not a boundary.

## Addendum: a message span that runs a command, and an absolute pathspec glob

Added on 2026-12-01, after a sixth automated security review of the pushed branch. Two more gaps, each
closed with a case in the same `hooks/hooks.test.mjs` test, allowed on the code at 1bf5209 and blocked
after:

- `git commit -m "$(git clean -fdx)"` hid the sweep, because the check reads the command without its
  commit message, and the shell runs a command substitution inside double quotes. The cause was in
  `withoutMessage`, which other guards share, so its own record is
  `FIX-2026-12-01-message-span-hid-a-command.md`.
- An absolute pathspec glob (`git checkout -- '/proj/.claude/*'`) was matched as if relative, and git
  makes it relative to the repository first. An absolute or drive-letter pathspec glob now fails
  closed.

The review also named a pathspec that starts with `-` after `--`; such a word cannot match the seat's
path, which starts with `.` or `a`, so it stays skipped, with a comment that says why. It named the
shell parser dropping `git checkout` operands before `--`; this check reads every word after the verb,
with or without `--`, so it does not depend on the parser there.

## Addendum: a quoted parenthesis, and a narrower second reading

Added on 2026-12-01. A pathspec with a parenthesis failed closed even inside quotes, so a worker's
`git add 'app/(group)/page.tsx'`, a Next.js route group, was blocked; and because the second reading
of the command removed every quote, the same word was read there as unquoted. Inside a word quoted
whole, a parenthesis, `%` or `@` is literal in bash and PowerShell, so it no longer fails closed, and
the second reading now removes only empty quote pairs and the quotes around a plain run (letters,
digits, `. / - _`), with `$'...'` read as `'...'`: `g""it`, `'stash'` and `active-pers''ona` are still
seen, while `'*'` and `'app/(group)/page.tsx'` keep their quotes. That reading only adds blocks.
`git -C commit checkout -m '*'`, allowed on the code at 387697e because the message scan took its
`'*'` for a message, now blocks; its cause is recorded in `FIX-2026-12-01-message-span-hid-a-command.md`.

## Addendum: a % inside quotes still fails closed

Added on 2026-12-01, after a ninth automated security review of the pushed branch. The addendum above
let `%` pass inside a word quoted whole, with the parenthesis. In PowerShell, `--%` anywhere after git
passes the rest of the line on with `%NAME%` expanded even inside quotes, and a `--%` before the verb
is not among the words this check reads, so `git --% checkout -- "%SPEC%"` passed on the code at
ec292ad. `%` now fails closed inside quotes too; a parenthesis and `@` stay literal there.
