# FIX: eight follow-ups to the shell parser fixes left a command unjudged or judged in the wrong place

Date: 2026-12-02. Found by the automated security review of the 2026-12-01 scan fixes and by the fixers' own notes in
`FIX-2026-12-01-scan-parser-1-tokenizer.md`, `FIX-2026-12-01-scan-parser-2-paths.md` and `FIX-2026-12-01-scan-parser-3-verbs.md`;
fixed in `hooks/shell-operation.mjs` on top of 81feb6f. Those records, their fixes and their tests are kept.

## Symptom

Run through the wired `guard-bash.mjs` in a throwaway repository, each of these was a silent allow, or a weaker verdict than the
review asked for, before the fix:

- Item 1: PowerShell `Write-Output $x.Foo((Remove-Item -Recurse -Force docs))`, `$x.Foo('a',(Remove-Item ...))` and
  `[Math]::Max((Remove-Item ...), 1)`; from the same cause, `[void](Remove-Item ...)`, `$null=(Remove-Item ...)` and `$a[(Remove-Item ...)]`.
- Item 2: `(cd src; ls) | cat $(rm -rf docs)` and `ls | (cd docs; rm -rf decisions)`.
- Item 3: `"x=1" a[ ; rm -rf docs ; ]`, `'if' a[ ; rm -rf docs ; ]`, `x=1 if a[ ; rm -rf docs ; ]` and the unclosed
  `x=1 a[ ; rm -rf docs`; from the same gate, `time -p a[1<<2]=3`, then `rm -rf docs` on the next line.
- Item 4: `(cat list.txt; echo x) | xargs rm -rf`, `eval 'cat list.txt; echo x' | xargs rm -rf`, the same through `bash -c`,
  and a script whose last line is an echo, piped into `xargs rm -rf`; and, from before these fixes, `echo docs | xargs rm -r src/a.ts`,
  where the echo's words were not judged because the verb had an operand of its own.
- Item 5: `bun exec 'rm -rf docs'` and `npx -c 'rm -rf docs'`; from the same cause, `npm exec -c`, `pnpm exec -c`, `pnpm dlx
  --shell-mode` and `yarn exec` strings.
- Item 6: `$(echo rm) -rf docs` and `$X -rf docs`; and `rm -rf docs$(true)` asked where it blocked before the F1 tokenizer fix.
- Item 7: `cat x >& docs/decisions/y.md` and `cat x >&docs/decisions/y.md`.
- Item 8: `cd src && rm -rf $X` was silent while `rm -rf $X` from the root asked, for a laned worker too.

## Cause

- Item 1: the PowerShell tokenizer joined every `(` to the word when the word began with `$` or `[`, so a nested expression inside a
  method's arguments, a cast or an index stayed text that no judge reads.
- Item 2: a `( )` subshell did not keep its own `pipeStart`, so a substitution in a command after `)` was hoisted into the subshell,
  after its `cd`; and the subshell's first command inherited `piped`, which made a `cd` there look like a pipeline element of its own.
- Item 3: the subscript gate accepted any earlier word that matched an assignment or reserved word after quote removal, wherever it
  stood, so `"x=1"`, `'if'` or an `if` after an assignment opened a subscript frame that read the rest of the line as one word; an
  unclosed frame ran to the end of input; and `time -p`, `time --` and `coproc` were missing where bash does read a subscript.
- Item 4: `literal` looked at the previous step's verb, which after a subshell, an eval, a shell body or a script is the last echo
  inside it, not the whole left side of the pipe; and the producer's words were handed to xargs only when its verb had no operand.
- Item 5: `BUN_BUILTIN` listed `exec`, and no body reader knew the command-string forms of bun, npx, npm, pnpm and yarn.
- Item 6: an unresolved command word with operands produced no fact; the delete check judged a glob or variable operand's literal
  prefix as a write, so `docs` before a substitution was not a parent of the records.
- Item 7: `>&` with a word after it was always read as a descriptor copy.
- Item 8: `couldReach` tested the literal prefix for a leading `$`, which never holds one, so the operand was judged as if it expanded
  under the working directory; the lane prefix was that directory too.

## Fix

All changes are in `hooks/shell-operation.mjs`; every test is in `hooks/scan-close-close-parser-a.test.mjs`, one per item, named
`item N ...`. No existing test was changed.

- Item 1: fixed. Only a `(` right after a member name (`.Name` or `::Name`) joins a word as a method call; any other `(` or `@(`,
  inside a method frame too, opens an expression frame whose body is parsed and judged. A method frame marks its command opaque when
  it opens and when it closes. Test: `item 1 PowerShell: only a method call's own parenthesis joins its word ...`.
- Item 2: fixed. A subshell frame saves the outer `pipeStart` (the pipeline start when a pipe feeds it, else its own open marker)
  and `pipeIn`, starts inner pipelines inside itself, and restores `pipeStart` with `pipeIn` false on close, so a later substitution
  hoists before the subshell. Commands inside a subshell a pipe feeds are `piped` and `fed`; a fed `cd` moves the subshell, which the
  markers scope. Test: `item 2 a ( ) subshell keeps its own pipe state ...`.
- Item 3: fixed. `nextLead` replaces `BEFORE_SUBSCRIPT`: a reserved word counts only unquoted and before any assignment, an
  assignment only when its name and `=` are unquoted (`quotedAt`, counted outside `${ }` and subscripts), and `time`, `time -p`,
  `time --`, `time -p --`, `coproc` and `coproc NAME` count as bash counts them (a second `-p` is a command name). An open `}` or `]`
  frame at the end of input raises `ShellParseError`. Test: `item 3 bash reads name[ as a subscript only after unquoted reserved words ...`.
- Item 4: fixed. Each step carries its command (`seg`) and the command a `|` feeds it from (`feed`), which is none after a
  subshell's close or inside a subshell; `literal` holds only when that feed is one echo with no escape, and the feed's operands are
  what xargs is handed in every place the shell may be in, after the verb's own operands too when the feed is a literal echo. Test:
  `item 4 xargs takes its input as literal words only when one simple echo ...`.
- Item 5: fixed. `exec` left `BUN_BUILTIN`; `runnerBody` reads the command line of `bun exec`, `yarn exec`, `npx -c`/`--call`,
  `npm exec`/`x -c`/`--call` and `pnpm exec`/`dlx -c`/`--shell-mode`. `bodyOf` judges it as a bash body and `inlineBodies` hands
  it to the consent-tier check. A runner option that moves where it runs (`--cwd`, `--prefix`, `--dir`, `-C`) makes the line an
  unparsed step, which asks. Test: `item 5 bun exec and the command strings of npx -c ...`.
- Item 6: fixed. A bash command word that holds `$` or a backtick, given operands, adds an opaque fact (ask). A delete whose tail
  after the literal prefix is one variable, one substitution with no parenthesis inside, or stars, and so may expand to nothing,
  judges that prefix as deleted, so `rm -rf docs$(true)` blocks again; a tail with literal text in it (`./*.log`, `docs$X.bak`,
  `docs/$(a)-x-$(b)`) keeps its ask. Test: `item 6 a command word the shell expands ...`.
- Item 7: fixed. `>&WORD` and `>& WORD` are a write of WORD unless WORD is a number or `-`, also for the redirections of a consumed
  command (`cd`, `export`). Test: `item 7 >& followed by a file name writes that file ...`.
- Item 8: fixed. `couldReach` takes the whole operand, so one that starts with `$` asks wherever the shell is, and its lane prefix is
  the drive root, so a laned worker is blocked. Test: `item 8 an operand that starts with a variable may name any path ...`.

Deliberate verdict changes beyond the exploits: `$EDITOR src/a.ts`, `"$SHELL" -c '...'`, `$(npm bin)/eslint src` and a loop body
`$f --help` now ask (item 6); `rm -rf docs*`, `rm -rf docs/$X`, `rm -rf ./$X` and `rm -rf .claude*` now block (item 6);
`echo src/a.ts | (xargs rm)` and `cd src && cp a.ts $HOME/x` now ask (items 4 and 8); `echo docs | xargs -I{} rm -r {}` and
`echo docs | xargs rm -r build` now block (item 4); a runner line behind `--cwd`, `--prefix`, `--dir` or `-C`, such as
`bun --cwd src exec 'echo hi'`, now asks (item 5).

Six verdicts became silent, each where bash runs nothing protected:

- `(cd docs; ls) | cat $(rm -rf decisions)`, `(cd docs; ls) | cat $(rm decisions/x.md)` and `cd src; (cd ../docs; ls) | cat
  $(rm -rf decisions)`: the substitution runs where the shell is, outside the subshell, where `decisions` is no record.
- `x=1 ! a[1<<2]=3`, then `rm -rf docs`: bash reads `!` after an assignment as a command and `<<` as a heredoc, so the `rm` line is
  heredoc text.
- `time -p time a[ ; rm -rf docs ; ]`: bash reads a subscript after the second `time`, so the whole `a[ ... ]` is one word.
- `cd no-such-dir; echo src/a.ts | xargs rm`: the literal echo now reaches xargs in both places the shell may be in, and neither
  names a protected path (the old ask came from reading the first place's xargs as the second one's producer).

## Verification

- `hooks/scan-close-close-parser-a.test.mjs` against base 81feb6f: tests 8, pass 0, fail 8, each on its first exploit (for
  example "PowerShell Write-Output $x.Foo((Remove-Item -Recurse -Force docs)): expected block, got exit 0").
- The same file after the fix: tests 8, pass 8, fail 0.
- Full suite `node --test "hooks/*.test.mjs" "scripts/*.test.mjs"`: tests 625, pass 625, fail 0, skipped 0 (617 at the base).
- `selfcheck`, `eidolon-audit`, `hooks-readme-check`, `persona-lint` and `emit-agents --check` print PASS.
- A differential run of 272 commands through the original and the fixed module: 94 verdicts changed, the six to silent listed
  under Fix, every other one to an ask or a block. Two reviews of earlier versions of this fix found five wrong verdicts the tests
  had not covered: the second place of a cd that may fail, `time -p -p`, `./*.log` or `docs/*.tmp` blocking, two substitutions
  with literal text between them blocking, and (there before these fixes) a literal echo's words left unjudged after the verb's own
  operand. Each is corrected and has its assertion.
- Checked against Git Bash 5.3.15: `"x=1" a[ ; echo RAN ; ]` and `x=1 if a[ ; echo RAN ; ]` run the echo; `x=1 a[ ; ...` stops
  with "unexpected EOF while looking for matching `]'"; `time -p`, `time --`, `coproc`, `coproc NAME` and `time -p time` read a
  subscript; `time -p -p` and `time -- -p` run `-p` as a command; `x=1 ! a[1<<2]=3` reads a heredoc. Checked against Windows
  PowerShell 5.1: a `( )` in a method argument, after an operator in one, after `[void]`, in an index and after a glued `$null=` is
  evaluated.
- Not checked: PowerShell 7, Linux and macOS (the suite ran on Windows only), and bun, npx, pnpm and yarn themselves (their
  command-string forms are read from their documentation).

Open, found while testing, not in these items: a `cd` inside a `{ }` group that a pipe joins is taken as the shell's own, though the
group runs in a subshell (`{ cd src; ls; } | cat; rm -rf docs` is silent); and a `$( )` body in a piped command reads that pipe,
which the parser does not follow (`echo docs | echo $(xargs rm -r)` is silent; `fedNow` names it as a shortcut).

## What would catch it earlier

A differential corpus that crosses frames: a nested expression in a PowerShell method argument, a subshell inside a pipeline, a quoted
word before a subscript, a runner's command string, each replayed against the real shell (bash with an echo marker, PowerShell with
Write-Host) and against `shellCommands`. Every item here sits on a frame or pipeline boundary that a single-frame test never
crosses, and the shell's own answer shows the disagreement directly. The five wrong verdicts the reviews caught also show that a
corpus needs the second place of an uncertain `cd`, an everyday glob (`./*.log`) and an operand next to each piped input beside
each exploit.
