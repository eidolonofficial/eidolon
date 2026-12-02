# FIX: eleven shell verbs and tools were modeled so that a write, a delete or a run went unjudged

Date: 2026-12-02. Found by the Claude Security scan of 2026-12-01 (findings F6, F7, F28, F33, F34, F35, F36, F37, F55, F78 and
F82, each upheld by the verifier panel; F33 carries F100 in its also_at list); fixed in `hooks/shell-operation.mjs`. This record
follows `FIX-2026-12-01-scan-parser-1-tokenizer.md` and `FIX-2026-12-01-scan-parser-2-paths.md`, whose fixes and tests are kept.

## Symptom

Every Bash and PowerShell guard judges a command through the verbs and tools `shell-operation.mjs` models. Where that model did not
know what a verb or tool really does with its arguments, a write or delete of a record, a hook, the settings or `.git` reached the
shell with no block and no ask. Run through the wired `guard-bash.mjs` in a throwaway repository, each of these was a silent allow
before the fix:

- `sed -n 'w .claude/skills/eidolon/hooks/guard-bash.mjs' .eidolon/scratch/evil.mjs` and `sed -n '1e rm -rf .claude/skills/eidolon' x` (F6)
- `xargs cp .eidolon/scratch/evil.mjs <<EOF`, a guard path, `EOF`; and `xargs rm -rf < list.txt` where list.txt names the installed skill (F7)
- `cp -pa /tmp/x.json .claude/settings.json`, `rsync -pa x.mjs hooks/lib.mjs` and `cp -pa x docs/decisions/0001.md` (F28)
- `go build -o docs/decisions/x.md ./cmd/x`, `go build -o .git/hooks/pre-commit .`, `pytest --junitxml=hooks/guard-bash.mjs`, and from
  F100 `npx rimraf docs/decisions` and `npx rimraf .git` (F33)
- `npm --prefix tools run build`, `yarn --cwd tools build` and `npm -w tools run build`, where tools/package.json says
  `"build": "rm -rf ../docs/decisions ../.git"` (F34)
- PowerShell `[IO.File]::WriteAllText('docs/decisions/2026-x.md','/cat' )` (F35)
- PowerShell `$null = [IO.File]::WriteAllText('docs/decisions/2026-x.md','')` and `$r=[IO.Directory]::Delete('docs/decisions',$true)` (F36)
- PowerShell `'docs/decisions' | ri -Recurse -Force`, `gci docs/fixes | rd` and `'DECISIONS.md' | erase` (F37)
- `coproc rm -r docs`, `command -p rm -r docs` and `time -p rm -r .` (F55)
- `python -m cleanup`, where cleanup.py calls `shutil.rmtree('docs/decisions')`; `python cleanup.py` already blocked (F78)
- `bun run build`, where package.json says `"build": "rm -rf docs/decisions hooks"`; `npm run build` already blocked (F82)

## Cause

- F6: `pathEntries` modeled sed only for `-i`. Without it sed returned no entries, which counted as modeled, so the unmodeled-verb
  net was skipped, and the script, whose `w FILE`, `W FILE` and `s///w FILE` write a file and whose `e` and `s///e` run a shell
  command, was never read.
- F7: `executable` unwraps xargs, so the step was `cp evil.mjs` alone. Only `xargs -a FILE` asked; a heredoc, a here-string or a
  `<` redirect fed the real operands unseen, and so did a pipe from any command whose output is not its arguments (`cat list.txt |`).
- F28: `parseArgs` read every single-dash word through `psParam`, for every verb in every shell, so a POSIX cluster such as `-pa`
  became `-Path` and took the next word as the source, leaving the real destination unjudged.
- F33: the inert list held build and test runners that write a file their options name (go, cargo, make, jest, vitest, mocha,
  pytest) and package runners that hand their operands to another program (npx, npm, pnpm, yarn, bun, deno), so the net that asks
  about a protected operand or flag value never ran for them.
- F34: `scriptTarget` skipped `--prefix`, `--cwd`, `--workspace` and `-w` with their values and read the script from the working
  directory's package.json, not from the one the option names.
- F35: the verb of a PowerShell line was `basename()` of its first word, so in `[IO.File]::WriteAllText('x','/cat' )` the verb was
  `cat`, which is inert, and the net never ran. `[IO.File]::` calls were scanned only in a .ps1 file or a -Command body.
- F36: a PowerShell `$name = value` with a value that is not a literal forgot the variable and produced no step at all, so the code
  after the `=` was never judged.
- F37: a cmdlet with no path operand produced no entry, though PowerShell binds piped input to its `-Path`; only the full name
  `Remove-Item` reached the raw delete nets, not `ri`, `rd` or `erase`.
- F55: `executable` knew a fixed set of wrappers. `coproc`, `setsid`, `doas`, `busybox` and a `trap` body were not among them, and
  after `command`, `time` or `exec` an option (`-p`, `-a NAME`) became the command word. The net then judged the real verb's operands
  without the delete op, so a parent of a protected path (`docs`, `.`) was never asked about.
- F78: for `python -m NAME` the operand search stopped at `-m`, so the module, which python runs from the working directory, was never read.
- F82: bun went down the plain-file branch: `bun run NAME` and a bare `bun NAME` never looked in package.json, and `bun install` never
  read the install lifecycle scripts.

## Fix

All changes are in `hooks/shell-operation.mjs`. Each finding's test is in `hooks/scan-fix-parser-3-verbs.test.mjs` and its name starts
with the finding id.

- F6 (test F6): sed has its own branch. `sedArgs` reads sed's options as GNU getopt does (`-e`, `--expression` and a cut-short
  `--expr=`, `-f`, `-l`, clusters such as `-ne`, a glued `-es/a/b/`, BSD's `-i ''`), and `sedScript` walks the script as GNU sed reads
  it: addresses, blocks, labels, the a, i and c text, s and y with any delimiter. `w`, `W` and the w flag of s become write entries; an
  `e` command or the e flag of s, a `-f` script file, a form the reader does not know, or (when the command may expand variables) a `$`
  that is not a `$` address becomes an opaque entry, which asks. `find -exec sed` asks when its script writes or runs.
- F7 (test F7): xargs feeding a mutating verb asks when its input is a heredoc, a here-string, a `<` redirect, or a pipe from anything
  but a literal `echo` (one with no -e and no backslash). The operands of a producer are still handed on, now split at blanks as xargs
  splits them, so `ls docs | xargs rm -r` and `echo docs | xargs rm -r` keep their block.
- F28 (test F28): PowerShell parameter binding (`psParam` and the value parameters) applies only to a PowerShell cmdlet or an alias or
  function for one, in a PowerShell step; a native program such as rsync, ln or chmod keeps its short-flag clusters as flags. In the
  same class, a `cp`, `mv`, `ln` or `install` cluster whose first letter that takes a value is t (`cp -pt DIR`, `cp -tDIR`) names the
  target directory, while in `cp -St` or `install -oroot` the t belongs to the value of `-S SUFFIX` or of install's `-m`, `-o` or `-g`,
  so the last operand is still the destination; and rsync is no longer read as having `-t DIR` (rsync's `-t` is `--times`). The first
  and the last were silent before (`cp -pt docs/ /tmp/fake/decisions`, `rsync -t /tmp/x/ docs/`).
- F33 (test F33): go, cargo, make, jest, vitest, mocha, pytest, npx, npm, pnpm, yarn, bun and deno are off the inert list, so the net
  asks when a protected path is among their operands or flag values. rimraf is a deleting verb, and the net judges a parent of a
  protected location too when an argument names a delete or move verb (with an npm version suffix removed, `rimraf@5`) or when
  pytest's `--basetemp` is given, since pytest empties that directory.
- F34 (test F34): `packageRun` keeps the directory a manager option names (npm `--prefix` and `-C`, pnpm `--dir`, `-C` and `-w`, yarn
  `--cwd`, also after the script name) and an npm workspace or `yarn workspace NAME` given as a directory, and the script is read from
  there as well as from the working directory. Every workspace (`--workspaces`, `-ws`), a pnpm filter or recursive run, yarn
  workspaces, a workspace named by its package name and a directory held in a variable ask.
- F35 (test F35): a PowerShell first word that is an expression (it starts with `[`, `(`, `@` or `$`, or holds `::`) is its own verb, so
  the net judges it. Every PowerShell line also gets the `[IO.File]::` and `[IO.Directory]::` part of the .ps1 scan (`scanSteps` with
  `netOnly`), which judges each literal target where it points and blocks a record, settings or skill write. The net's call check also
  judges each argument of a call where the step runs, so a path relative to a `Set-Location` asks.
- F36 (test F36): an assignment whose value is not one literal word forgets the variable and has its value judged as a command of its
  own (a following segment, so a chained assignment is followed too). A statement longer than one value word is still judged whole,
  as before, so `$f = Get-Item DECISIONS.md; $f.Delete()` keeps the question it raised.
- F37 (test F37): in PowerShell a piped mutating cmdlet with no path operand takes its producer's paths as operands: what a listing
  cmdlet names (Get-ChildItem, Get-Item, Resolve-Path, Get-Location and their aliases), read with PowerShell's parameter rules, or the
  working directory when it names none; or a lone word, also split at commas (`'docs','src'`). Any other producer asks. A native
  program fed by a PowerShell pipe (`git log | sed ...`, `Get-Content f | perl -pe ...`) reads text, not paths, and is not affected.
- F55 (test F55): `executable` unwraps `coproc` (and `coproc NAME {`), `setsid`, `doas` and `busybox`, and skips the options of
  `command`, `exec` (`-a NAME`) and `time` (`-p`, GNU time's `-f` and `-o`). A `trap BODY SIGNAL` body is parsed as an eval body, and
  `trap` is in `EVALS`, so a body naming a protected path keeps the consent-tier ask. A cd behind `command -p` or `time -p` moves the
  shell, as it does in bash.
- F78 (test F78): `python -m NAME`, also `-mNAME` and a cluster ending in m, reads the files python runs from the working directory:
  each parent imported on the way (its `__init__.py`, or a module of that name, which runs before the import fails), then `NAME.py` or
  `NAME/__init__.py` and `NAME/__main__.py`. A module not found there is an installed one and is not read, as before.
- F82 (test F82): `bunRun` sends `bun run NAME` and a bare `bun NAME` that is not a builtin to the package.json script of that name,
  then to a file of that name; a name that is neither asks, since `bun run` falls back to any program on the PATH. `bun install`,
  `i`, `add`, `remove` and `update` read the install and prepare lifecycle scripts. `bun test`, `bun build` and `bun x` are bun's own.

No existing test was changed. Deliberate verdict changes, found by differential runs of 269 everyday commands through the original and
the fixed module (169 general, 100 PowerShell, wrapper and sed forms; 12 verdicts changed, none to a silent allow, plus 2 sed lines
whose probe turned a written backslash-n into a real newline inside an s command, which sed itself rejects), and by single probes:

- silent to ask: `pnpm -r test`, `pnpm --filter web dev` and `yarn workspace web add react` where web is no directory (a workspace the
  parser cannot place); `sed "s/VERSION/$VERSION/" f` (a variable inside a sed script); `grep -rl foo src | xargs sed -i ...` and
  `cat files.txt | xargs -I{} cp {} build/` (xargs fed by a command's output); `Get-ChildItem *.log | Remove-Item`, as
  `Remove-Item *.log` already asks at the root; `trap 'kill $PID' EXIT`, as an eval or `bash -c` body with a variable asks;
  `$n = (Get-ChildItem docs/decisions).Count`, as the same expression without the assignment already asked; `find . -execdir npm test ;`.
- silent to block: `bun install`, `bun add` and `pnpm --dir web install` in a project whose lifecycle script deletes a record.
- ask to block: `[IO.File]::Move`, `Copy` and `Delete` of a record or settings file, and PowerShell `$out = git commit --no-verify -m x`
  (now a commit-quality block, since the value is judged as the git command it is).
- block to block under another guard: `mv -ft . /tmp/x/DECISIONS.md` blocked as a delete of the root before and as an overwrite of the
  decision log now. `[IO.File]::WriteAllText('hooks/...')` joins the net's question to hook-integrity's.

Parts of the recommendations that belong to other files are not done here, and each finding's exploit is closed without them: adding
`ri`, `rd` and `erase` to the raw `DELETE` net in `deletion-guard.mjs` and the `DESTRUCTIVE` net in `protected-paths-guard.mjs` (F37);
and `hooks/README.md`, whose inert list, opaque_execution and unmodeled_verb entries and modeled verbs now describe less than the code does.

## Verification

- `hooks/scan-fix-parser-3-verbs.test.mjs` run against a copy of the hooks with the original `shell-operation.mjs`: 11 tests, 0 pass,
  11 fail, each on its first exploit assertion (for example "sed w onto the installed guard: expected block, got exit 0",
  "xargs cp fed by a heredoc: expected ask, got stdout:", "python -m cleanup: expected block, got exit 0").
- The same file against the fixed module: 11 tests, 11 pass.
- Full suite `node --test "hooks/*.test.mjs" "scripts/*.test.mjs"`: 365 tests, 365 pass, 0 fail, 0 skipped (354 before, plus the 11 new tests).
- `selfcheck`, `eidolon-audit`, `hooks-readme-check` and `persona-lint` print PASS. `emit-agents --check` could not run: this branch
  has no `scripts/emit-agents.mjs` and no `agents/` directory.
- 69 adversarial variants of the exploits (sed with blocks, labels, `$w`, `0~3w`, `--expr=`, `-z`; xargs from sort, `0<`, `-0`; echo
  with `$'...'`; `npx -y rimraf`, `rimraf@5`; `coproc {`, `setsid -f`, `busybox sh -c`, `trap --`, `unshare`, `firejail`;
  `[void][IO.File]::Delete`, `[IO.File]::Replace`, `[IO.Directory]::Move`; `pwd | ri`, `Get-Item docs, src | ri`): 67 gate, and the
  other 2 are right to pass (`cd tools && python -m cleanup` removes tools/docs/decisions, not the records; bun does not run a .py file).
- The tests ran on Windows. No assertion depends on the platform; the corpus runs used Windows path rules too.
- A review of the first commit found two over-reaches, fixed in a second commit with tests: the cluster rule read the t of `cp -St`,
  `cp -bSt` and `install -oroot` or `-gstaff` as the target directory, which turned two blocks and two asks into silent allows; and the
  pipeline rule asked about a PowerShell pipe into sed or perl. After the second commit, 21 copy, move, link, install and rsync shapes
  probed through both modules gave the same verdict or a stricter one (5 from silent to block), and the corpora above were unchanged.

Open, found while testing and not part of these findings: `npm install` and `npm ci` do not read the install lifecycle scripts (pnpm
and yarn do through the script name, and bun now does); xargs feeding git (`git ls-files | xargs git rm`) is not judged; runner wrappers
such as `uv run`, `poetry run` and `pipenv run` are not unwrapped (`uv run python -m cleanup` is silent); `bun exec "..."` and
`npx -c "..."` run a command string that is judged only by the names it shows; PowerShell method calls on a variable (`$f.Delete()`) and
ForEach-Object script blocks are judged only by the names they show; the line-level `[IO.File]::` scan resolves a literal from the
directory the command starts in, so after a `Set-Location` such a call asks instead of blocking; PYTHONPATH and `python -I` or `-P` are
not followed for `python -m`; and an unknown yarn option that takes a value (`--cache-folder DIR`) can still shift the script name.

## What would catch it earlier

A verb oracle: for each verb and tool the parser models or calls inert, a table of its argument grammar (which options take a value,
which write a file, which run a command, which read operands from standard input or a pipe, which package.json or module they load),
taken from the tools' own help and checked by running them under a file-access tracer in a scratch tree, replayed against
`pathEntries`, `scriptTarget` and `executable` on every change. Every finding here is a form the model did not know: sed's w and e,
xargs's standard input, a POSIX cluster read as a PowerShell parameter, a runner's output option, a package manager's directory option,
python -m, bun run, a PowerShell expression, assignment and pipeline binding, and a wrapper's options.
