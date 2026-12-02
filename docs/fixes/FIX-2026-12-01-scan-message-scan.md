# FIX: a commit message that the shell or git runs was hidden from the guards

Date: 2026-12-01. Found by a Claude Security scan of the 0.2 branch at 9f44eda (findings F76 and F85,
both LOW), in `withoutMessage` in `hooks/lib.mjs`. The deletion, protected-paths, hook-integrity,
runtime-integrity, commit-quality, persona-conduct and visual-evidence checks all read a command through
it. Fixed the same day, test first: `hooks/scan-fix-message-scan.test.mjs`. This follows
FIX-2026-12-01-message-span-hid-a-command.md; its quote-aware scan and its tests stay.

## Symptom

`withoutMessage` drops a quoted `-m` message, and the body of a quoted commit heredoc, on the premise that
the text is an inert argument of git. Two kinds of command broke that premise, and every net read them
without the text that ran:

- F85: the scan took a word `git` anywhere in a command for a git command. In `sh -s git commit <<'EOF'`
  with the body `rm -rf docs/decisions`, and in `sh -c 'eval "$3"' git commit -m 'rm -rf docs/decisions'`,
  the words `git commit` are arguments of `sh`, which runs the dropped text. The deletion guard did not
  block. The only verdict left was the runtime-integrity guard's generic ask about an interpreter body.
- F76: a `git` that the same command redefines runs the message. `git() { eval "$3"; }; git commit -m
  'rm -rf .git hooks docs/fixes'` was allowed with no ask. So were an alias, a PATH change, `./git`, a
  DEBUG trap that reads `BASH_COMMAND`, and a function name that `eval` builds from pieces. Git itself
  runs the message when told to open an editor (`git -c core.editor=sh commit -e -m '...'` runs
  COMMIT_EDITMSG with sh) or when a config hook gets the message file (`git -c hook.x.event=commit-msg -c
  hook.x.command=sh commit -m '...'`). Both were allowed. A worker could use either route to run
  `git clean -fdx` past the seat check.

## Cause

The scan judged a message inert by looking at the git command alone. Whether the word `git` runs the
real git, and whether git runs its message, depends on the rest of the line: where the word stands, what
the line defined before it, and the git command's own edit flag and config options, in any spelling the
shell accepts.

## Fix

All of it is in `withoutMessage` in `hooks/lib.mjs`.

- F85: git counts only as the first word of a simple command, spelled `git` or `git.exe` with no path.
  Test: "F85: git commit in the arguments of another program is no git command, so its message and
  heredoc stay".
- F76, the shell route: the scan stops and keeps the rest of the line as written at any of these:
  - the first word of a simple command that is neither `git` nor `cd`;
  - a `(`, `{` or `}` inside a command: a function definition, a process substitution, a script block or
    a literal brace, after which the command can go on;
  - `git config`;
  - a git option the scan cannot read.

  A function, an alias, eval, a trap, a PATH or hash change, a path to git or `sh -c` changes the git
  command only from before it, so any of them keeps every message after it. A command after the commit
  cannot change the git that already ran, so a message before it still goes. Tests: "F76: a git that the
  same command redefines, or reaches by PATH or a path, keeps its message" and "F76: a worker cannot reach
  the controller seat through a message that git or a redefined git runs".
- F76, the git route: within one git command, any of these means git runs the message:
  - an edit flag (`-e`, `-ae`, `-em`, `--e` and longer, quoted or not);
  - a word with a `$` or a leading `@`, either of which can become one, as `-$_` does;
  - a `hook.*` config option, given with `-c` or `--config-env`.

  Then no message of that command goes, and if one already went, the whole command is returned
  unchanged. The same happens when the scan stops after a message of that command went, since the
  construct it cannot read may be the flag (`-\e`). The `&` of `2>&1`, `<&3` and `&>file` is now part of
  a redirection, as bash reads it, and no longer separates commands, so a flag after it stays in its
  command. Test: "F76: git told to open an editor or run a hook on its message keeps the message, in
  every spelling".
- A control test keeps the usual forms dropping. It covers `git add -A && git commit -m ...`,
  `cd sub && git commit ...`, `(cd sub && git commit ...)`, `2>&1`, `&>/dev/null`, `-c user.name=x`, and a
  pipe or a command after the commit. Test: "a message still goes when every command before it is plain
  git or cd and nothing has git run it".

No existing test changed.

What this costs: in some lines the nets now read the message, and it can block or ask where it did not:

- a word other than `git` or `cd` comes before the commit, such as an assignment (`GIT_AUTHOR_DATE=...
  git commit`), `npm test &&`, `if`, `for`, `env` or `command`;
- a `git config` comes before the commit;
- the git command has a `$` word, or a short cluster that holds an `e` (`-Xtheirs`);
- a `(`, `{` or `}` appears inside an earlier command (`git log HEAD@{1} && git commit -m ...`).

## Verification

- `hooks/scan-fix-message-scan.test.mjs` has 5 tests. On the code at 2a6a57a (the branch tip;
  `hooks/lib.mjs` is unchanged since the scanned 9f44eda), all 5 fail. The control test fails only at its
  order assertion, and its other cases pass there. After the fix, 5 pass.
- The file holds 31 exploit commands. Each runs through `guard-bash.mjs`, or through
  `persona-conduct-guard.mjs` for the worker cases. On 2a6a57a, 27 were allowed with no ask and 4 asked:
  the two F85 lines, `function git` and the PowerShell function. After the fix, all 31 block.
- The full suite, `node --test "hooks/*.test.mjs" "scripts/*.test.mjs"`, gave 526 tests, 526 pass, 0 fail
  and 0 skipped (521 before). The selfcheck, audit, README, persona and agent gates pass.
- `withoutMessage` took at most 60 ms on thirteen 100,000-character inputs built to stress the scan:
  many messages, words, parentheses, redirections and heredocs.
- The PowerShell 5.1 parser on this machine rejects `&>` and `>&2`, and reads `2>&1 -e` and `{} -e` as
  git's words. PowerShell 7 was not installed here and was not checked.
- No exploit was run in a shell. The hooks were given each command as hook JSON.

## What would catch it earlier

A test for each way a line can make git run its message, with the dangerous text in the message and a
block asserted: a definition before git, git in another program's arguments, and an edit flag or config
hook in any spelling. Next to it, a control: the same message in a plain git line still passes.
`hooks/scan-fix-message-scan.test.mjs` now does this.

## Left open

- Text that git stored or printed, run later in the same line. `git commit -m 'rm -rf docs/fixes' && sh
  .git/COMMIT_EDITMSG` is still allowed. `git commit -m 'x;rm -rf docs/fixes' | sh` and `... && git log
  -1 --format=%B | sh` ask. The scan drops the message because a command after the commit cannot change
  what git was; the reader that runs the stored text is a later command. Neither F76 nor F85 covers this;
  it is reported for a separate fix.
- A hook or editor set before this command line. `git config hook.x.event commit-msg` and `git config
  hook.x.command sh` are each allowed on their own today, and a later `git commit -m '...'` then hands
  its message to sh. `withoutMessage` cannot see an earlier tool call. The commit-quality guard, which
  already blocks `core.hooksPath`, is the place for it.
- F76 also recommends a parser change: an opaque fact for `eval` or `sh -c` of a positional or unknown
  variable. That belongs in `hooks/shell-operation.mjs`, outside this fix.
