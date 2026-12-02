# FIX: six follow-ups to the git and net parser fixes left a git command string, a stored command or a protected command word unjudged

Date: 2026-12-02. Found by the automated security review of the 2026-12-01 scan fixes and by the fixers' notes in
`FIX-2026-12-01-scan-parser-1-tokenizer.md`, `FIX-2026-12-01-scan-parser-4-git.md`, `FIX-2026-12-01-scan-write-guards.md` and
`FIX-2026-12-01-scan-message-scan.md`; fixed in `hooks/shell-operation.mjs` on top of 42729f3, the close-parser-a fixes, whose record
(`FIX-2026-12-02-close-parser-a.md`), changes and tests are kept.

## Symptom

Run through the wired `guard-bash.mjs` in a throwaway repository, each of these was a silent allow before the fix:

- Item 1: `git -c alias.ls-remote=status ls-remote --upload-pack='rm -rf docs' /tmp/x` and `git -c alias.difftool=status difftool -x
  'rm -rf docs' HEAD`, and both again with the alias in `.git/config`.
- Item 2: `git push --e='rm -rf docs' /tmp/x`, `git clone --u=...`, `git ls-remote --u=...`, `git ls-remote --exec=...` and
  `git fetch-pack --exec=...`, each of which git 2.56 runs; `git archive --o=docs/decisions/x.md HEAD`, `git log --out=...` and
  `git format-patch --output-d=docs/fixes ...`; `git clean -n --no -f docs/decisions`; and `git clean -f --e -n docs/decisions`, which
  git 2.56 runs as a real clean (in a probe it removed an untracked file).
- Item 3: `git config --comment --get core.fsmonitor 'rm -rf docs'`, `git config -f -l core.editor '...'`, `git config set --comment
  --get ...` and `git config core.fsmonitor 'rm -rf docs' --get`. git 2.56 stores the command in each.
- Item 4: `git config core.fsmonitor 'sh build/watch.sh'`, `git config core.sshCommand 'ssh -i build/key'`, `git config --global
  core.fsmonitor x`, `git config core.editor vim`, `git config hook.x.command sh`, `git config hook.x.event pre-commit` and `git config
  trailer.x.cmd 'echo hi'`; and `git -c hook.x.command='rm -rf docs' -c hook.x.event=pre-commit commit -m x` and `git -c
  trailer.x.cmd='rm -rf docs' commit --trailer x=y -m x`, whose command was never judged.
- Item 5: `.claude/skills/eidolon/hooks/guard-bash.mjs`, `./hooks/guard-bash.mjs` and `hooks/rm -rf src` as a command. An unmodeled verb
  handed a parent of a protected location (`mytool docs`, `npx prettier --write .`) is silent before and after this fix; see Fix.
- Item 6: `git stash push docs/decisions/x.md`, `git clone -c core.fsmonitor='rm -rf docs' /tmp/x build/y` and `git clone --config
  filter.x.smudge='rm -rf docs' /tmp/x build/y`.

## Cause

- Item 1: `expandAlias` judged a name as typed only when it was in `GIT_BUILTIN` or had no alias, and `GIT_BUILTIN` held 59 of git's
  commands, without `ls-remote` and `difftool` among the keys of `GIT_RUNS_OPTION`. An alias of a missing name replaced the command git
  really runs, since git runs any command of that name before it reads aliases.
- Item 2: `gitOptionValues` took a prefix of a long option down to two letters; `gitWrites` matched `--output` and `--output-directory`
  only in full; `cleanArgs` took `--no-dry-run` from `--no-d` on and `--exclude` only in full, so after `--e` its value `-n` read as a
  dry run; `GIT_RUNS_OPTION` lacked ls-remote's hidden `--exec` and the options of fetch-pack and send-pack.
- Item 3: `configSets` returned no pair as soon as any word matched a read flag, wherever that word stood.
- Item 4: a stored command string was judged by its text alone, which may be harmless now and runs later from a git command that shows
  none of it; `hook.*.command`, `trailer.*.cmd` and `remote.*.uploadpack` were not in `GIT_RUNS_KEY`.
- Item 5: the net never looked at the command word, only at an unmodeled verb's arguments.
- Item 6: `gitEntries` read stash pathspecs only after `--`, and nothing read clone's own `-c` and `--config`.

## Fix

All changes are in `hooks/shell-operation.mjs`; every new test is in `hooks/scan-close-close-parser-b.test.mjs`, one per item, named
`item N ...`.

- Item 1: fixed. `expandAlias` judges every name as typed as well as its alias expansions. `GIT_BUILTIN` is now the list `git
  --list-cmds=builtins,main` prints for git 2.56, 170 names with every key of `GIT_RUNS_OPTION` among them, less nine names only some
  installs have (citool, gui, gui--askpass, gui--askyesno, gui.tcl, subtree, send-email, credential-wincred, update): where one is
  missing, git runs an alias of that name, so the parser keeps following it. `send-email` left the list for that reason. Test: `item 1 a
  name git runs is judged as typed even when an alias has that name, and the builtin list is the one git prints`.
- Item 2: fixed. `gitOptionValues` takes any prefix of a long option, one letter included. `gitWrites` reads any prefix of `--output`
  (and of `--output-directory` for format-patch) as the option, though git 2.56 refuses those prefixes. `cleanArgs` reads any prefix of
  `--no-dry-run` from `--n` on and any prefix of `--exclude` with its value, and spells an exclude as `--exclude=VALUE`, so the
  commit-quality guard no longer reads that value as a dry run. `GIT_RUNS_OPTION` gains ls-remote's `--exec`, fetch-pack's
  `--upload-pack` and `--exec`, and send-pack's `--receive-pack` and `--exec`. Test: `item 2 git takes any unique prefix of a long
  option, so a one-letter prefix of one that runs a command or writes a file is that option`.
- Item 3: fixed. `configSets` returns every candidate pair; only the get, list, unset, rename-section, remove-section and edit
  subcommands return none. Test: `item 3 a git config read flag counts only where git reads it as one, so an option value cannot hide
  what config stores`.
- Item 4: fixed. A `git config` set, or a clone `-c` or `--config`, of a key in `GIT_RUNS_KEY`, of `hook.NAME.event`, or of a key that
  holds `$` or a backtick, adds an opaque fact, which asks; the value is still judged as a command line, so a destructive one still
  blocks. `GIT_RUNS_KEY` gains `hook.NAME.command`, `trailer.NAME.cmd` and `trailer.NAME.command`, `remote.NAME.uploadpack` and
  `remote.NAME.receivepack`, `core.alternateRefsCommand`, `gpg.ssh.defaultKeyCommand` and `submodule.NAME.update`, each seen running an
  echo marker under git 2.56; `uploadpack.packObjectsHook` did not run in the probe and was left out. Test: `item 4 a command string git
  config stores runs later where no guard sees it, so storing one asks, and its text is still judged`.
- Item 5, the command word: fixed. A command word that is a path (it holds a slash or a backslash), or an unmodeled verb, naming a
  protected location itself adds an opaque fact, which asks. Test: `item 5 the net judges a command word that is a path, or an unmodeled
  verb, naming a protected location`.
- Item 5, a parent operand: left open. Counting a parent of a protected location (docs, .claude, .) among every unmodeled verb's
  operands was built and run: the full suite then failed 12 earlier tests that pin ordinary commands as silent (`docker build -t app .`,
  `npm run build` whose script is `tsc -p .`, for a worker too, `npm run docs`, `make docs`, `bun run lint`, `strace -f ls docs`,
  `cmd /c "dir src"`, `npx prettier --write .` and `npx eslint --fix .`). Three of those words are no path (a script name, a make target,
  cmd's `/c` switch read as the C: drive), so those tests do not assert the behavior the item removes, and an ask is a denial for an
  unattended worker. The base rule stays: a parent counts when an argument names a delete or move verb, or `--basetemp` is given. It
  needs an operator decision, and no test pins the gap either way.
- Item 6: fixed. `git stash push`, and a stash whose first word is `-p`, read every operand as a pathspec, past the values of `-m`,
  `--message` and `--pathspec-from-file`; clone's `-c` and `--config` (any prefix) are judged as `git -c` is, and ask as a stored
  command does (item 4). Test: `item 6 git stash push reads its pathspecs without --, and git clone -c and --config are judged as git -c
  is`.

One existing test changed: `F51` in `hooks/scan-fix-parser-4-git.test.mjs` listed `git config core.editor 'code --wait'` as silent.
Item 4 names `core.editor`, so that command moved to the asked list of the same test.

Deliberate verdict changes beyond the exploits: storing any command key asks, a harmless value too (`git config core.editor vim`,
`git config core.fsmonitor true`, `git config credential.helper manager`), and so does a `git config` whose candidate key holds `$`
(`git config -f "$F" user.name x`); `git clean -f -e -n` and `git clean -fe -n` ask, as forced cleans of the whole tree. Two verdicts
became silent, each where git runs nothing protected: `git maintenance run` and `git fetch-pack origin` beside a config-file shell alias
of that name, which git 2.56 ignores (the alias was followed, and asked about, before).

## Verification

- `hooks/scan-close-close-parser-b.test.mjs` against the base 42729f3 (the file copied into an extract of that commit): tests 6, pass 0,
  fail 6, each on its first exploit (for example "git push --e='rm -rf docs' /tmp/x: expected block, got exit 0").
- The same file after the fix: tests 6, pass 6, fail 0.
- Full suite `node --test "hooks/*.test.mjs" "scripts/*.test.mjs"`: tests 631, pass 631, fail 0, skipped 0 (625 at the base).
- `selfcheck`, `eidolon-audit`, `hooks-readme-check`, `persona-lint` and `emit-agents --check` print PASS.
- A differential run of 226 commands (everyday git, build, package-runner and shell commands, the sixty-command list and the silent lists
  of the tests named under Fix), each as the controller and as a laned worker, through the base and the fixed hooks: 452 verdicts, 14
  changed, all of them a `git config` store of a command key, from silent to ask.
- Checked against git 2.56.0.windows.3 with an echo marker in a scratch repository: one-letter prefixes for push `--e`, clone `--u` and
  ls-remote `--u` run the value, as do ls-remote `--exec`, fetch-pack `--exec`, send-pack `--exec` and the config keys added to
  `GIT_RUNS_KEY`; `git config` stores the value in each item 3 form; `git clean -f --e -n` deletes; a prefix of `--output` or
  `--output-directory` and archive's `--e` are refused; `git STATUS` is no command (subcommand names are case-sensitive).
- Not checked: Linux and macOS (the suite ran on Windows only), an older git whose command list is shorter, PowerShell 7, and a live
  Claude Code session.

## What would catch it earlier

A table generated from the git that runs the tests: `git --list-cmds=builtins,main` for the command list, and `git <cmd>
--git-completion-helper` for each subcommand's long options (hidden ones such as ls-remote's `--exec` still need a probe), marking every
option that takes a command or a file. A test that walks it, giving each such option at its one-letter prefix, putting a value-taking
option before each read flag and making each protected location a command word, would have shown every item here as a row. The
ordinary-command lists belong in the same run, so a rule that asks on `npm run docs` is seen before it ships.
