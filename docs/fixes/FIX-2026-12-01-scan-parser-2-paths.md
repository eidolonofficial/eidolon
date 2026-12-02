# FIX: shell operands were judged at paths the shell and the kernel do not open

Date: 2026-12-01. Found by the Claude Security scan of 2026-12-01 (findings F14, F15, F17, F27, F32, F39, F48, F57, F58, F60,
F64, F67 and F81, each upheld by the verifier panel); fixed in `hooks/shell-operation.mjs`. This record follows
`FIX-2026-12-01-scan-parser-1-tokenizer.md`, whose fixes and tests are kept.

## Symptom

Every Bash and PowerShell guard judges an operand by the absolute path `shellPathFacts` gives it. Where that path was not the
one the shell or the kernel opens, a write or delete of a protected path reached the shell with no block and no ask. Run through
the wired `guard-bash.mjs` in a throwaway repository, each of these was a silent allow before the fix (F81 asked where a Write or
Edit of the same file blocks):

- `cd no-such-dir; cp .eidolon/scratch/m.json .eidolon/policy-manifest.json`, `cd src; cd - >/dev/null; rm -rf .claude/skills/eidolon`
  and `pushd src; popd; rm -rf .claude/skills/eidolon` (F14)
- `rm -rf ~/<project>/.claude/skills/eidolon` for a project under the home directory (F15)
- `rsync -a --delete /tmp/e/ docs/`, `cp -r /tmp/fake/decisions docs/`, `rsync -a /tmp/x/ .claude/` and PowerShell
  `robocopy C:\e docs /MIR` (F17)
- `printf '{}'>.claude/settings.json` and `:>hooks/lib.mjs` (F27)
- `printf x > scr[i]pts/../.claude/skills/eidolon/hooks/guard-bash.mjs` (F32)
- `readonly TMPDIR=.claude/skills/eidolon/hooks; printf ... > $TMPDIR/guard-bash.mjs`, and in PowerShell
  `$env:TEMP='.claude\skills\eidolon\hooks'; Set-Content $env:TEMP\guard-bash.mjs ...` (F39)
- `rm -rf a/b/l/../.claude/skills/eidolon` where `a/b/l` is a link to `a` (F48)
- a worker held to `src/**` running `ln -s "$PWD" <its temp scratch>/p` or `New-Item -ItemType Junction -Path ... -Target $PWD` (F57)
- `cd s* && rm -rf ../.claude/skills/eidolon` (F58)
- on Windows, `printf '' > zz:/../.claude/skills/eidolon/hooks/guard-bash.mjs` and PowerShell
  `Set-Content -LiteralPath '\\.\C:\<root>\.claude\settings.json' -Value '{}'` (F60)
- on Windows, PowerShell `Set-Content -Path 'DECISIONS.md.' -Value x` and `Remove-Item -Recurse .claude\skills\eidolon.` (F64)
- on Windows, PowerShell `Remove-Item -Recurse -Force -LiteralPath /q/../<root without drive>/hooks` (F67)
- `cp /tmp/x.mjs .claude/skills/eidolon/hooks/guard-bash.mjs`, which only asked "editing the governance hooks; confirm" (F81)

## Cause

- F14: `steps` moved to every `cd` target unconditionally. bash runs the command after `;`, `||` or a newline in the old
  directory when a cd fails (a missing target, one an earlier command removed, one that cannot be entered). `cd -` has no
  operand the old code accepted, `popd` was not a cd verb, and PowerShell's `sl`, `chdir`, `Push-Location`, `Pop-Location` and
  `-Path:x` were not followed. A cd run through `env`, `nohup` or another wrapper, in a pipe or in the background moved the model
  but not the shell.
- F15: a leading `~` was resolved as a folder named `~` under the working directory.
- F17: a copy, move or sync destination was one write of that exact path. A destination that is a parent of a protected path
  (`docs/`, `.claude/`, the root) got no fact, so neither the name a source lands under (`docs/decisions`, `./DECISIONS.md`,
  `.claude/settings.json`) nor rsync `--delete` and robocopy `/MIR` were judged.
- F27: the tokenizer appended an unquoted `>` or `<` to the word before it unless that word was a descriptor number, so
  `x>file` was one word and no redirection.
- F32: a glob operand was judged by its literal prefix only; a `..` after the glob climbs out of that prefix.
- F39: an operand starting with `$TMPDIR`, `$TEMP`, `$TMP` or `$env:TEMP` returned as scratch before any check, even when the same
  command rebinds the variable (`readonly`, `local`, `read`, `for`, `printf -v`, a sourced file, `$env:TEMP = ...`,
  `Set-Item env:TEMP`). In PowerShell `$TEMP` is an ordinary variable with no value, not the temp directory, and was scratch too.
- F48: `path.resolve` folds `..` lexically before `canonicalPath` resolves links; the kernel follows a link first, then applies
  the `..`.
- F57: for a symbolic link or junction whose target held a glob or variable, the operand returned before any fact was made, so
  the lane check never saw where the link points. New-Item's `-Value` spelling of a link target was not read at all.
- F58: after `cd <glob>`, an operand whose `..` folded the glob away was classified by its raw spelling against the directory
  before the glob.
- F60: `cleanOperand` cut everything after the first colon past the drive letter, so `zz:/../x` was judged as `zz` and
  `\\.\C:\...` as `\\.\C`.
- F64: Windows drops trailing dots and spaces from each path segment; the parser kept them, so the anchored record and authority
  patterns missed `DECISIONS.md.`.
- F67: the MSYS `/x/` to `X:` rewrite also ran for PowerShell, where a leading `/` is the root of the current drive.
- F81: `protectedKind` returned `hooks` for any `hooks/*.mjs` path before it tested the authority pattern that holds
  `.claude/skills/eidolon/`, and runtime-integrity blocks only authority facts.

## Fix

All changes are in `hooks/shell-operation.mjs`. Each finding's test is in `hooks/scan-fix-parser-2-paths.test.mjs` and carries the
finding id in its name.

- F14 (test F14): the tokenizer records whether a command is joined by `&&` (`and`) and how it ends (`term`). `steps` follows a set
  of places instead of one directory. A cd is sure only when it is the first thing the line does and its target exists and can be
  entered; otherwise the places it left stay as a fallback that joins again at the first command not joined by `&&`, and each
  command is judged in every place. `cd -` goes to the tracked previous directory, `pushd` and `popd` keep a stack, and a form the
  parser cannot follow (an unknown previous directory, an empty stack, a stack rotation, two operands, a variable or substitution
  target such as `cd $OLDPWD`, a relative target when CDPATH is set) adds an unknown place, where a later relative mutation asks.
  A cd behind a wrapper, in a pipe or in the background does not move the shell. bash matches `cd`, `pushd` and `popd` by exact
  case; PowerShell adds `sl`, `chdir`, `Push-Location` and `Pop-Location` and reads `-Path`, `-LiteralPath` and `-Path:x`.
  A cd, an export or a declaration that the walk consumes still has its redirections judged, in the place it starts from, so
  `popd > docs/decisions/x.md` keeps the block it had and `cd src > DECISIONS.md` and `export x=1 > DECISIONS.md`, silent before,
  now block.
- F15 (test F15): a leading `~` or `~/` is read from the home directory (`~+` from the working directory) as well as literally;
  `~user`, `~-` and a `~` after a command that rebinds HOME ask. A bare bash `cd` goes home.
- F17 (test F17): a copy or move into a directory also writes `<dir>/<name>` for each source, with the whole tree under it
  (`parents`). A source spelled as its contents (rsync `src/`, `src/.`, `cp -T`, every robocopy and xcopy source) writes the
  directory itself with its tree, and a glob source is judged as `<dir>/<glob>`, which asks when it could reach a protected path.
  rsync `--delete` and its kin and robocopy `/MIR` and `/PURGE` delete what lands there; rsync `--remove-source-files` and robocopy
  `/MOV` and `/MOVE` delete the sources. robocopy's destination is its second operand.
- F27 (test F27): an unquoted `<` or `>` ends the word before it unless that word is a descriptor number, `&` or `{fd}`. Inside
  `(( ))` and `$(( ))` the word is not split, since there they compare or shift; the operator itself is read there as before,
  because bash reads a `((` that `))` does not close as nested subshells (checked in Git Bash: `((echo hi > f) )` writes `f`).
- F32 (test F32): an operand with a `..` after its first glob or variable character is judged folded (`scr[i]pts/../x` is `x`);
  when nothing protected is found and the `..` climbs out of a name that is not on disk, it asks, and the lane check gets a prefix
  outside the root.
- F39 (test F39): `rebound` lists the steering variables a command may rebind: a name written anywhere but where it is read, or
  any of them when the command sources a file, binds a name it builds at run time, or in PowerShell touches an `env:` path, the
  Environment type, a call, a script or an item path built at run time. A rebound temp variable is no scratch place: a mutation
  through it asks. `readonly` and `local` assign like `declare`, so `readonly TMPDIR=...` is followed to its value and blocks.
  `$TEMP` is scratch in bash only and `$env:TEMP` in PowerShell only.
- F48 (test F48): `protectedKind` judges every reading of an operand: as written, from the home directory, and the kernel's reading
  (`physicalPath`), which follows each existing link before the `..` after it. A `..` that climbs out of a name not on disk yet (a
  link the same command may create) asks.
- F57 (test F57): a symbolic link or junction whose target holds a glob or variable gives the lane check a `glob` fact, pointing
  anywhere for a target that starts with a variable. New-Item reads `-Value` as a link target, and `cp -s` and `mklink` are
  modeled as links.
- F58 (test F58): after `cd <glob>`, the operand is classified by the joined path, and a `..` out of the glob asks.
- F60 (test F60): on Windows, a stream suffix is cut from the last segment only, `\\?\` and `\\.\` before a drive are dropped, and
  an operand with a colon in an earlier segment, a name ending in a colon or a device path with no drive asks when nothing
  protected is found in its lexical reading.
- F64 (test F64): on Windows, trailing dots and spaces are dropped from each segment before classifying.
- F67 (test F67): the MSYS drive rewrite runs for bash only. Each step carries its language, so a PowerShell body decoded inside a
  bash command is read as PowerShell.
- F81 (test F81): the authority pattern is tested before the hook-file pattern, so a shell write to
  `.claude/skills/eidolon/hooks/*.mjs` blocks, as a Write or Edit does. The repository's own `hooks/` stays the controller's ask.

No existing test was changed. Deliberate verdict changes, found by a differential run of 143 everyday commands through the
original and the fixed module: `cp -r node_modules/.bin/* .` asks (a glob copied into a directory that holds protected paths);
`rm -rf src/*/../dist` asks (a glob followed by `..`); on Windows `cp src/a.ts src/b:c.ts` asks (its `<dir>/<name>` reading has a
colon in an earlier segment) and `Remove-Item HKCU:\Software\X` asks (a PowerShell drive); `cd no-such; rm -rf docs` blocks; a
redirection on a cd or a declaration blocks where it names a record (above). Also
by design: a write to a `.git/hooks/*.sh` file is authority (it blocks, as `.git/hooks/pre-commit` already did), and a `;`-joined
cd after any other command judges the next commands in both places, so `rm -rf dist; cd build; rm -rf *` blocks.

Parts of the recommendations that belong to other files are not done here, and each finding's exploit is closed without them:
a raw-text net for `hooks/` and `.claude/skills/eidolon/` covering writes (F32; `lib.mjs` defines `HOOKS_SEGMENT` and
`HOOKS_GOV_FILE` but no guard uses them); rejecting glob operands with `..` in `lanes.mjs` (F32; the lane now gets a prefix
outside the root from this file instead); and judging a Write or Edit through an outside alias by its canonical path
(`lanes.mjs` and `operation.mjs`, F57: a link made before the guards ran, or by the controller, still lets a worker's Write through
`/tmp/p/...` count as scratch).

## Verification

- `hooks/scan-fix-parser-2-paths.test.mjs` run against a copy of the hooks with the original `shell-operation.mjs`: 13 tests,
  0 pass, 13 fail, each on its first exploit assertion (for example "a missing cd target, then ;: expected block, got exit 0",
  "PowerShell /q/.. onto hooks: expected block, got exit 0").
- The same file against the fixed module: 13 tests, 13 pass.
- Full suite `node --test "hooks/*.test.mjs" "scripts/*.test.mjs"`: 354 tests, 354 pass, 0 fail, 0 skipped (341 before, plus
  the 13 new tests).
- `selfcheck`, `eidolon-audit`, `hooks-readme-check` and `persona-lint` print PASS. `emit-agents --check` could not run: this
  branch's base has no `scripts/emit-agents.mjs` and no `agents/` directory.
- The tests ran on Windows. F60, F64 and F67 give POSIX its own assertions (a colon and a trailing dot are ordinary name
  characters there); those POSIX branches were not run here.
- A differential run of 143 everyday commands (cd and pushd forms, copies, moves, syncs, redirections, temp variables, links,
  PowerShell cmdlets, a worker's commands) through the original and the fixed module changed the 5 verdicts listed under Fix.
- The cd tests, the existing `cd src; rm hooks/useAuth.ts` among them, assume CDPATH is unset in the hook's environment: a set
  CDPATH makes every relative cd uncertain, so commands after it are also judged at the root and in an unknown place.

Open, found while testing and not part of these findings: a variable at the start of an operand is judged as if it expanded under
the working directory (`couldReach` holds a `$` check that never fires), so `cd src && rm -rf $X` stays silent while the same
command from the root asks; `cd x || exit` judges the commands after it in both places although the shell would have exited; and a
redirection glued to a word inside an unclosed `((` (`((echo hi>DECISIONS.md) )`) is still not split, as before this fix.

## What would catch it earlier

A path oracle: for each operand spelling in a corpus (`~`, `..` after a link and after a glob, a failed `cd`, `cd -`, glued
redirections, Windows streams, trailing dots, device prefixes and PowerShell drives), the file the shell and the kernel actually
open, captured once from real shells in a scratch tree (for example `strace -e trace=openat` on Linux, Process Monitor on Windows),
compared with the path `shellPathFacts` reports. Every finding here is a place where the parser's path and the opened path differ,
and such a table shows the difference directly.
