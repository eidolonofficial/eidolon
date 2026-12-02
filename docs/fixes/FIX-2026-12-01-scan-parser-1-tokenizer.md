# FIX: the shell tokenizer read 15 constructs differently from bash and PowerShell

Date: 2026-12-01. Found by the Claude Security scan of 2026-12-01 (findings F1, F2, F3, F4, F5, F10, F11, F12,
F13, F25, F26, F29, F44, F50 and F59, each upheld by the verifier panel); fixed in `hooks/shell-operation.mjs`.

## Symptom

Every Bash and PowerShell guard reads a command through `shellCommands` in `hooks/shell-operation.mjs`. Where
that tokenizer split, joined or skipped text differently from the shell that runs it, a protected path or a
hook-skipping git flag reached the shell without any guard seeing it. Run through the wired `guard-bash.mjs`
in a throwaway repository, each of these was a silent allow before the fix:

- `cp evil.mjs $() .claude/skills/eidolon/hooks/guard-bash.mjs` and `rm -rf $(true) .claude/skills/eidolon` (F1)
- `echo "$(rm -rf .cl''aude/skills/eidolon)"` and ``echo "`rm -rf docs`"`` (F2)
- `cat <<EOF # notes`, then `EOF`, then `rm -rf docs` on the next line (F3)
- `cat <<'EOF'x`, then `EOFx`, then `rm -rf docs` (F4)
- `rm -rf .g\` and a newline and `it/hooks` (F5)
- `cp x $'.cla\u0075de/settings.json'`, where bash reads four hex digits and the parser read six (F10)
- PowerShell `echo 'a`'; Remove-Item -Recurse -Force docs # '` (F11)
- PowerShell `Remove-Item -Recurse -Force` on `.git` in typographic quotes (F12)
- PowerShell `Remove-Item -Recurse -Force ('.g'+'it')` (F13)
- `git commit 2>&1 --no-verify -m wip`, `git 2>&1 commit -n`, `rm 2>&1 -r docs` (F25)
- `echo $((1<<2))`, then `git commit --no-verify -m x` on the next line (F26)
- `rm -rf do\cs` and `rm -rf .gi\t` (F29)
- `bash -c 'p=.cl; printf {} > ${p}aude/settings.json'` and `bash -c 'rm -rf "$0"' docs` (F44)
- PowerShell `cmd /c rd /s /q do^cs` and Git Bash `cmd //c rd //s //q docs` (F50)
- `bash -c -x 'rm -rf docs'` and `sh -c -- 'rm -rf docs'` (F59)

## Cause

The tokenizer modeled each shell with shortcuts that bash and PowerShell do not take:

- F1, F2: `$( )` and backticks ended the surrounding command, so the words after them became a new command whose
  verb was a path. Inside double quotes the body was kept as plain text and never parsed.
- F3: the comment branch consumed the newline, so the heredocs opened on that line started one line late.
- F4: the heredoc delimiter was the first quoted part only (`'EOF'` of `'EOF'x`), not the whole word.
- F5: a backslash-newline was kept as a newline inside the word instead of being removed.
- F10: the ANSI-C u escape read up to eight hex digits; bash reads at most four (the U escape reads eight).
- F11: a PowerShell backtick escaped the next character inside single quotes too, where it is literal, and the
  PowerShell 7 escapes were not decoded.
- F12: the typographic quotes PowerShell accepts (U+2018 to U+201E) were ordinary characters.
- F13: a PowerShell `( )` expression argument stayed literal text, which matches no protected path.
- F25: every unquoted `&` was a separator, so `2>&1`, `>&2` and `&>` split the command in two.
- F26: any unquoted `<<` opened a heredoc, including an arithmetic shift inside `$(( ))`, `(( ))`, `$[ ]`,
  `${ }` and an array subscript, so the following lines were skipped as heredoc body.
- F29: an unquoted backslash before an ordinary character was dropped only in the command word.
- F44: a `bash -c` or `eval` body holding `$` or a backtick produced no step and no ask.
- F50: `cmd /c` was unwrapped without cmd's caret escape and `%VAR%` expansion, and `//c` was not recognized.
- F59: the word right after `-c` was taken as the command string, though bash accepts options after `-c`.

## Fix

All changes are in `hooks/shell-operation.mjs`, in `shellCommands` and its helpers, `ansiC`, `executable`,
`bodyOf`, `bodySteps` and `INLINE_FLAG`. Each finding's test is in `hooks/scan-fix-parser-1-tokenizer.test.mjs`
and carries the finding id in its name.

- F1 (test F1): `$( )`, backticks, `<( )`, `>( )` and an extglob `@( )` stay in the word they appear in. A
  frame stack sets the surrounding word and command aside while the body is read as commands of its own; the body
  commands come first, in an open and close marker pair, and the word resumes with the substitution's text in it.
  That text carries a `$`, so the judges treat the operand as a variable they cannot place (a mutation of it asks).
  A process substitution becomes the `/dev/fd/63` path bash passes. When the word is in a command that a pipe
  feeds, the body moves before the whole pipeline, so `ls docs | xargs rm -r$(true)` still hands `docs` to the
  xargs command. The word `case` inside a substitution or a subshell raises `ShellParseError` (an ask): a case
  pattern's `)` cannot be told there from the `)` that closes them. So does an unterminated substitution.
- F2 (test F2): the same frames open inside double quotes, so a quoted substitution's body is parsed and judged.
  A backtick body is read whole with the backslashes bash removes first, then parsed on its own.
- F3 (test F3): the comment branch stops before the newline, so the newline is processed and the pending heredocs
  start on the right line.
- F4 (test F4): `heredocWord` reads the whole delimiter word with quotes and backslashes removed. A delimiter
  holding `$` or a backtick, or a `<<` with no word, raises `ShellParseError`.
- F5 (test F5): a backslash-newline is removed, unquoted and inside double quotes, and so is a backslash before
  CR LF (joining is the reading that can spell a protected name).
- F10 (test F10): the u escape reads one to four hex digits and the U escape one to eight.
- F11 (test F11): in PowerShell a backtick escapes only in double quotes and bare words. `psEscape` decodes
  `` `0 `a `b `f `n `r `t `v `` and `` `u{hex} `` as PowerShell 7 does and reads `` `e `` as the letter e, as
  Windows PowerShell 5.1 does, because the letter is the reading that can spell a protected name. A backtick
  before a blank between words is a blank, as in PowerShell.
- F12 (test F12): U+2018 to U+201B open and close single-quoted strings and U+201C to U+201E double-quoted ones,
  including here-strings. U+2013 to U+2015 at the start of a word read as `-`, so `-Path:docs` spelled with a
  typographic dash is a parameter.
- F13 (test F13): a PowerShell `( )` or `@( )` argument, and one glued to a bare word, is a frame like `$( )`:
  its body is parsed, and the argument becomes `$( ... )`, which the judges cannot place. A method call such as
  `[IO.File]::Delete(...)` keeps its parentheses in the word as before.
- F25 (test F25): the `&` of `>&` and `<&` stays in its operator, `&>` and `&>>` start one, and the `|` of `>|`
  stays only after an unquoted `>`. Redirections and their targets move to the end of the command's words, so
  `git 2>&1 commit` reads `commit` as the subcommand. A quoted `">x"` is not a redirection.
- F26 (test F26): `$((` and `((` open an arithmetic frame in which `<<` is a shift and `#` is no comment.
  `${ }`, `$[ ]` and the `name[ ]` subscript of an assignment (only where every earlier word is an assignment or a
  reserved word, not after `env`, `sudo` or `declare`) are read as bash reads them: one word, ended by the first `}`
  for `${` and by the matching `]` for brackets, inside which a blank, `;`, `&`, `<<`, `#` or parenthesis is a
  character; quotes, escapes and nested expansions keep their meaning. Bash refuses an unclosed one. These rules
  were checked against Git Bash (`${x//{/}` ends at the first `}`, `$[a[1]+2]` nests, `declare a[1<<2]=3` and
  `env a[1<<2]` are heredocs).
- F29 (test F29): bash mode drops an unquoted backslash before any character in every word. The parser used to
  keep those backslashes in arguments, and `cmd /c copy src\a.ts .claude\settings.local.json` blocked only
  because of that; for a `cmd` command that reading is still judged, as a scoped duplicate before the bash
  reading, so no earlier verdict is lost.
- F44 (test F44): `bodySteps` returns an unparsed step (an opaque fact, which asks) for a body holding `$` or a
  backtick, after the existing check that keeps the consent-tier ask for a body naming a protected path.
- F50 (test F50): `cmd /c`, `/k`, `//c` and `//k` are recognized in `executable`, `bodyOf` and `INLINE_FLAG`.
  A `cmd` body with a caret, `%` or `!` is not unwrapped, and `bodySteps` turns it into an unparsed step (an ask).
- F59 (test F59): `bodyOf` skips the options bash and sh accept after `-c` (`-x`, `+e`, `-o VALUE`, `--`, `-`)
  and takes the first other word as the command string.

No existing test was changed. Deliberate verdict changes, all from block to ask or from silent to ask:
`cd $(git rev-parse --show-toplevel) && rm -rf docs` asks, as the quoted form already did (the `cd` target is
unknown, so `docs` after it cannot be placed); `rm -rf docs$(true)` asks (the operand is no longer split at the
`$(`); a `case` inside a substitution or a subshell asks, for example `(cd /tmp; case x in esac); rm -rf docs`,
which blocked before; and `eval "$(ssh-agent -s)"`, `bash -c "echo $HOME"` and a PowerShell `cmd /c "echo 50%"`
now ask.

Parts of the recommendations that belong to other files are not done here: sending a path-shaped or unmodeled
verb through the unmodeled-verb net (F1) and treating a parent of a protected location as protected in that net
(F50) are in `shellPathFacts`; adding `rd` and `erase` to the raw delete nets (F50) is in
`runtime-integrity-guard.mjs`, `deletion-guard.mjs` and `protected-paths-guard.mjs`; quote removal before the raw
name nets (F2) is in `runtime-integrity-guard.mjs`. Each finding's exploit is closed by the tokenizer change alone.

## Verification

- `hooks/scan-fix-parser-1-tokenizer.test.mjs` run against a copy of the hooks with the original
  `shell-operation.mjs`: 15 tests, 0 pass, 15 fail, each on its first exploit assertion (for example
  "cp past an empty $(): silent allow", "bash -c -x: expected block, got exit 0").
- The same file against the fixed module: 15 tests, 15 pass.
- Full suite `node --test "hooks/*.test.mjs" "scripts/*.test.mjs"`: 341 tests, 341 pass, 0 fail, 0 skipped
  (326 before, plus the 15 new tests).
- `selfcheck`, `eidolon-audit`, `hooks-readme-check` and `persona-lint` print PASS. `emit-agents --check` could not
  run: this branch's base commit (71cd118) has no `scripts/emit-agents.mjs` and no `agents/` directory.
- A differential run of 170 commands (the exploits above, everyday commands such as heredoc commit messages,
  `2>&1 | tee`, `<( )` with `diff`, `for f in $(ls src)` and PowerShell `$( )` in strings, and adversarial ones
  aimed at the new frames) through the wired hook, once with the original `shell-operation.mjs` and once with the
  fixed one: 68 verdicts changed, none of them to a silent allow. The changes that are not from silent to a gate
  are the six from block to ask listed under Fix.

Open, found while testing and not part of these findings (the verdict is the same before and after this fix):
`$(echo rm) -rf docs` and `$X -rf docs` (a command word the parser cannot resolve); PowerShell
`Remove-Item src,docs` (a comma array); PowerShell script blocks such as `if (Test-Path docs) { Remove-Item docs }`;
a `$( )` inside an unquoted heredoc body or a PowerShell `@" "@` here-string; `env -S "echo x; rm -rf docs"`
(the wrapper string is flattened into one command); `cmd /c cd src && rm -rf docs` (the child's `cd` is tracked
as the shell's); and `cat x >& docs/decisions/y.md` (`shellPathFacts` reads `>&` with a separate target as a
descriptor copy).

## What would catch it earlier

A differential corpus: a table of commands with the words and commands bash and PowerShell actually produce for
them (captured once from real shells, for example with `printf '%s\n'` and `[Environment]::GetCommandLineArgs()`),
replayed against `shellCommands` on every change. Every finding here is a place where the tokenizer and the shell
disagree about word or command boundaries, and such a table shows the disagreement directly instead of waiting for
a reviewer to construct the bypass. Quoting, heredoc, substitution and redirection cases belong in it first.
