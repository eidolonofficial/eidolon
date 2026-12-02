# FIX: git was modeled so that its file writes, aliases, config, work tree and command strings went unjudged

Date: 2026-12-02. Found by the Claude Security scan of 2026-12-01 (findings F8, F9, F21, F22, F38, F40, F47, F51, F62, F63, F70, F72, F73
and F83, each upheld by the verifier panel); fixed in `hooks/shell-operation.mjs`. This record follows
`FIX-2026-12-01-scan-parser-1-tokenizer.md`, `FIX-2026-12-01-scan-parser-2-paths.md` and `FIX-2026-12-01-scan-parser-3-verbs.md`, whose
fixes and tests are kept.

## Symptom

Every guard that judges git (commit-quality, deletion, protected-paths, hook-integrity, runtime-integrity, the lanes) reads it through
`gitOperations` and `shellPathFacts` in `hooks/shell-operation.mjs`. Where that model did not know what git really does with a command
line, a write or delete of a record, a hook, the settings or the installed skill, a hook-skipping commit or a force push reached git with
no block and no ask. Run through the wired `guard-bash.mjs` in a throwaway repository, each of these was a silent allow before the fix:

- `git log -1 '--format=tformat:process.exitCode=0' --output=.claude/skills/eidolon/hooks/guard-bash.mjs` and
  `git diff --output=docs/decisions/x.md` (F8)
- `git format-patch -o docs/decisions HEAD~1`, `git archive -o docs/decisions/x.md HEAD`, `git bundle create DECISIONS.md HEAD` and
  `git checkout-index -a --prefix=.claude/skills/eidolon/` (F40)
- `git apply --stat --apply p.diff`, which applies the patch (F9)
- `X='commit --no-verify' git --config-env=alias.ci=X ci -m wip` and `M=true git --config-env=remote.origin.mirror=M push` (F21)
- `git -c alias.a='b --no-verify' -c alias.b=commit a -m x` and `git -c alias.x=y -c alias.y=push x --force origin main` (F22)
- `git -c alias.ci=status -c alias.ci='commit --no-verify' ci -m x`, and from the same class `git -c alias.push=status push --force origin
  main`, where git runs the builtin push and ignores the alias (F38)
- `GIT_CONFIG_PARAMETERS="'alias.ci'='commit '\''--no-verify'\'''" git ci -m x`, and a `'\''` that shifts the quotes so a later
  `'core.hookspath'='/tmp/h'` on a new line is hidden (F63)
- `HOME=$PWD/.eidolon/scratch/h git commit -m 'feat: x'`, `XDG_CONFIG_HOME=... git ...`, and PowerShell `$env:HOME = 'C:/x'; git commit` (F70)
- `git --work-tree=docs clean -fdx decisions fixes insights` and `GIT_WORK_TREE=docs git clean -fdx decisions` (F47)
- `git --git-dir=/tmp/x/.git sync` and `GIT_COMMON_DIR=/tmp/x/.git git sync` (F83)
- `GIT_EDITOR='rm -rf docs' git commit --allow-empty`, `git rebase -x 'sh evil.sh' HEAD~1` and `git -c core.fsmonitor='rm -rf docs' status` (F51)
- `git clean -fden docs/decisions` and `git clean -fdxen`, where the n is the value of -e (F62)
- `git checkout HEAD 'docs/decisions/*.md'` (F72)
- `printf 'docs/decisions/x.md' | git restore --source=HEAD~9 --pathspec-from-file=-` and `git rm -f --pathspec-from-file=list.txt` (F73)

## Cause

- F8, F40: `gitEntries` modeled only the pathspecs of checkout, restore, stash, reset, clean, rm, mv and apply and returned no entries for
  every other subcommand. No entries counted as modeled, so the flag-value net for unmodeled verbs never ran for git, and the files that
  `--output`, format-patch `-o`, archive `-o`, `bundle create` and checkout-index `--prefix` write were never judged.
- F9: any of `--check`, `--stat`, `--numstat` or `--summary` made `git apply` read-only, though `--apply` (or an abbreviation down to
  `--ap`) turns applying back on.
- F21: `--config-env=<key>=<variable>` was read like `-c`, with the variable's name taken as the value.
- F22: `resolveGit` expanded an alias once; git follows an alias to another alias until it reaches a command.
- F38: the first command-line definition of an alias was used, while git uses the last; and a command-line alias named like a builtin hid
  the builtin, which git runs anyway.
- F63: GIT_CONFIG_PARAMETERS was split at every `'`, so git's `'\''` and `'\!'` escapes cut a value short or shifted every later entry,
  and the raw hooks-path net stopped at the first newline.
- F70: only GIT_CONFIG_GLOBAL and GIT_CONFIG_SYSTEM counted as a swap of the global config; HOME, XDG_CONFIG_HOME and, for git for Windows,
  USERPROFILE, HOMEDRIVE and HOMEPATH choose the same files. A plain `HOME=x` assignment was not seen as reaching git, though HOME comes from
  the environment and keeps its export, and PowerShell `$env:` assignments were not followed at all.
- F47: `--work-tree` and GIT_WORK_TREE were skipped. Git reads pathspecs from the top of the work tree when the directory it runs in is
  outside it, and in a work tree other than the repository's own every file looks untracked, so clean, checkout and the rest land elsewhere.
- F83: `--git-dir` was skipped and GIT_COMMON_DIR not read, though both make git read another repository's config, aliases and hooks.
- F51: the command strings git runs through the shell (an editor, a sequence editor, a pager, an ssh command, an external diff, a filter, a
  fsmonitor hook, rebase `--exec`, bisect run and the like) were never parsed.
- F62: any short cluster holding an n was a dry run, though in `-fden` the n is the value of `-e`; `--no-dry-run` was not read either.
- F72: a checkout operand before `--` counted as a path only when it existed on disk, so a glob was dropped, though git reads every
  operand after the first as a pathspec.
- F73: `--pathspec-from-file` hands git pathspecs that no argument shows.

## Fix

All changes are in `hooks/shell-operation.mjs`. Each finding's test is in `hooks/scan-fix-parser-4-git.test.mjs` and its name starts with
the finding id. The hook runs there with an empty home directory, so no alias from the machine's own git config takes part.

- F8, F40 (tests F8, F40): `gitWrites` gives a write entry for the value of `--output` on any subcommand (glued or spaced), format-patch
  `-o` and `--output-directory`, archive `-o` (also at the end of a short cluster such as `-9o`), the file of `bundle create` (past the
  value of `--version`), and checkout-index `--prefix`: each file at the prefix followed by its path, and the prefix's directory with its
  tree for `-a`, `--stdin` or no file. git takes any prefix of `--prefix` (`--pref=`, `--p=`), and so does the parser; it takes no prefix
  of `--output` or `--output-directory`, which git rejects. `gitEntries` returns these with its pathspecs.
- F9 (test F9): apply is read-only only when a read-only flag is present and no `--ap`, `--app`, `--appl` or `--apply` is; otherwise it is
  the opaque entry it was before (an ask).
- F21 (test F21): `gitInvocation` splits the spec at its last `=`, as git does, and takes the value from the command's environment (a
  prefix assignment or an export, also a PowerShell `$env:` assignment). A variable the command does not set is spelled `$<variable>` and
  gives an opaque fact, which asks; key checks such as core.hooksPath still block on the key.
- F22, F38 (tests F22, F38): `expandAlias` follows an alias to the command it reaches, again and again, stopping at a loop as git does, and
  follows every definition of each name: those of the config files and those of the command line (`-c`, `--config-env`, GIT_CONFIG_KEY_n
  whatever GIT_CONFIG_COUNT says, GIT_CONFIG_PARAMETERS). Git uses the last one; judging all of them means neither the order of the scopes
  nor GIT_CONFIG_COUNT can hide it. A builtin (matched by exact case, as git matches it) runs as typed, and a command-line alias of its
  name is judged as well, as before. A command-line alias value holding `$` or a backtick is expanded by the shell first, so it asks.
  `gitOperations` returns an operation for each subcommand reached, and `shellPathFacts` judges the pathspecs of each. Past 16 levels or
  32 expansions the rest asks.
- F63 (test F63): `configParameters` reads GIT_CONFIG_PARAMETERS as git's `parse_config_env_list` and `sq_dequote_step` do: blank-separated
  `'key=value'`, `'key'='value'` and `'key'=` entries, each a run of single-quoted parts joined by `'\''` or `'\!'`. A value git rejects
  ("bogus format") asks. The environment's config is put before `-c`, as git applies it, and the raw GIT_CONFIG_PARAMETERS and
  GIT_CONFIG_VALUE_n checks in `overridesHooksPath` read across newlines.
- F70 (test F70): `overridesHooksPath` also counts GIT_CONFIG_NOSYSTEM, HOME, XDG_CONFIG_HOME, USERPROFILE, HOMEDRIVE and HOMEPATH in the
  environment git gets (commit-quality and hook-integrity block on it, as they do for GIT_CONFIG_GLOBAL). A plain assignment of one of
  those variables, or a declare, readonly or local of one, is an export in `steps`, since it comes from the environment; a PowerShell
  `$env:NAME = value` is recorded as an export too.
- F47 (test F47): `gitInvocation` keeps the last `--work-tree` and `--git-dir`, and `gitPlaces` finds where git reads pathspecs: the
  directory it runs in when that is inside the work tree, and the top of the work tree otherwise (GIT_WORK_TREE counts, and `--git-dir` or
  GIT_DIR with no work tree makes that directory the top). Pathspecs are judged there and, when that differs, where the command runs, as
  before, so no earlier verdict is lost. A command that writes the work tree (checkout, restore, reset, clean, stash, rm, mv, apply, am,
  checkout-index, read-tree, switch, merge, pull, rebase, cherry-pick, revert, sparse-checkout) on a work tree other than the repository's
  own asks, and so does a work tree the parser cannot read. A magic pathspec now means the whole tree from its top, not from the directory
  git runs in, so `cd src && git checkout -- :/` is judged at the top.
- F83 (test F83): `overridesGitDir` judges `--git-dir` (glued or spaced) and GIT_COMMON_DIR as it judges GIT_DIR: anything but the
  project's own `.git`, or a value holding a variable, blocks.
- F51 (test F51): `gitStringSteps` judges, as a command line run from the top of the work tree, every command string git may hand to the
  shell: GIT_EDITOR, GIT_SEQUENCE_EDITOR, VISUAL, EDITOR, GIT_PAGER, PAGER, GIT_SSH_COMMAND, GIT_SSH, GIT_EXTERNAL_DIFF, GIT_PROXY_COMMAND,
  GIT_ASKPASS and SSH_ASKPASS in the environment; config keys that name a program (core.editor, sequence.editor, core.pager, pager.*,
  core.fsmonitor, core.sshCommand, core.askPass, core.gitProxy, interactive.diffFilter, diff.external, diff.*.command, diff.*.textconv,
  filter.*.clean, smudge and process, merge.*.driver, difftool and mergetool cmd, credential helpers, gpg programs, sendemail commands)
  given with `-c` or the environment, or stored with `git config`; rebase `-x` and `--exec` (also at the end of a cluster, `-ix`),
  difftool `-x`, `--upload-pack`, `--receive-pack` and `--exec`, and bisect run. A long option counts down to a two-letter prefix
  (`--exe=`, `--upload-p=`), as parse-options takes a unique prefix, and for `git config` every word after a key name is judged as its
  value, so no option, however abbreviated (`--fil FILE`), can shift which word is stored. A string holding `$` or a backtick, or one that
  cannot be parsed, asks, as a shell body does. submodule foreach runs its command in every submodule, a place the parser does not
  follow, so it asks.
- F62 (test F62): `cleanArgs` reads git clean's options as parse-options does: `-e` and `--exclude` take the rest of the cluster or the
  next word, whatever it starts with, and the last of `-n`, `--dry-run` and `--no-dry-run` decides, each also as a prefix (`--dry`,
  `--no-d`). The operation commit-quality reads gets
  its options one per word, with a dry run spelled `-n` only when it is one, so its own no-pathspec ask also sees `git clean -fdxen`.
- F72 (test F72): a checkout operand after the first is always a pathspec; the first is one when it is on disk, a glob (`*`, `?`, `[`) or a
  magic pathspec. Option values (`-b`, `-B`, `--orphan`, `--conflict`, `--pathspec-from-file`) are skipped.
- F73 (test F73): `--pathspec-from-file` (or an abbreviation down to `--pathspec-fr`) on checkout, restore, stash, reset or rm gives an
  opaque fact, which asks.

No existing test was changed. Deliberate verdict changes, all stricter, found by differential runs through the original and the fixed
module (218 everyday git commands, 0 changed; 99 adversarial variants, 59 changed: 44 from silent to block, 9 from silent to ask, 5 from
ask to block, 1 ask to an ask with another first label):

- silent to ask: `git submodule foreach ...`; `git --config-env=<key>=<var>` when the command does not set the variable (for example
  `git --config-env=http.extraHeader=AUTH fetch`); `git -c alias.x="$X" x`; a git command string holding `$` (`GIT_EDITOR='sh -c "$X"'`,
  `git -c core.pager='less $X' log`); `cd src && git --git-dir=../.git clean -fdx a` (a work tree other than the repository's own).
- silent to block: any git command with HOME, XDG_CONFIG_HOME, USERPROFILE, HOMEDRIVE, HOMEPATH or GIT_CONFIG_NOSYSTEM in its environment
  (`export HOME=/x; git status`, `XDG_CONFIG_HOME= git status`), as GIT_CONFIG_GLOBAL already blocked; `git -c alias.push=status push
  --force origin main`; `cd src && git checkout -- :/`.
- ask to block: rebase `--exec` and sequence editors whose command deletes a record (the whole-tree ask was the only question before).
- Kept as before by design: a command-line alias of a builtin's name is judged along with the builtin, so `git -c alias.commit='commit -n'
  commit -m x` still blocks though git ignores that alias; and a pathspec under a shifted work tree is also judged from the directory git
  runs in, so `git --work-tree=src checkout -- docs/decisions/x.md` still blocks though git writes `src/docs/decisions/x.md`.
- Every definition of an alias is judged, so a command-line definition no longer hides a config-file definition of the same name: with
  `alias.pf = push --force` in the repository config, `GIT_CONFIG_KEY_0=alias.pf GIT_CONFIG_VALUE_0=status git pf origin main` blocks
  (git ignores GIT_CONFIG_KEY_0 without GIT_CONFIG_COUNT and pushes with force).

Parts of the recommendations that belong to other files are not done here, and each finding's exploit is closed without them: the same
clean parsing in `commit-quality-guard.mjs` (F62; its ask now works from the normalized options this file hands it), a glob check in
commit-quality's `treeTarget` (F72; the facts block the exploit), reading aliases from the effective git directory and passing it to the
whole-tree spawns (F83; a foreign `--git-dir` now blocks outright), and GIT_COMMON_DIR in commit-quality's PowerShell `GIT_ENV` list (F83;
a PowerShell `$env:GIT_COMMON_DIR` assignment is now an export the parser judges).

## Verification

- `hooks/scan-fix-parser-4-git.test.mjs` run against a copy of the hooks with the original `shell-operation.mjs`: 14 tests, 0 pass,
  14 fail, each on its first exploit assertion (for example "git log --output onto the installed guard: expected block, got exit 0",
  "git apply --stat --apply .eidolon/scratch/p.diff: expected ask, got stdout:", "git clean -fden docs/decisions: expected block, got exit 0").
- The same file against the fixed module: 14 tests, 14 pass.
- A review of the first commit found that git's parse-options takes a unique prefix of a long option, which the new parsers matched only
  by full name. A second commit reads the prefixes for checkout-index `--prefix`, clean's `--dry-run` and `--no-dry-run`, the options that
  carry a command string and bundle create's `--version`, and reads `git config` values without relying on its options. The assertions it
  added fail on the first commit's module (3 of the 14 tests, first on "git checkout-index --p=docs/ decisions/x.md: expected block, got
  exit 0", "git rebase --exe='rm -rf docs' HEAD~1: expected block, got exit 0" and "git clean -n --no-dry -f docs/decisions: expected
  block, got exit 0") and pass on the fixed one.
- Full suite `node --test "hooks/*.test.mjs" "scripts/*.test.mjs"`: 379 tests, 379 pass, 0 fail, 0 skipped (365 before, plus the 14 new
  tests).
- `selfcheck`, `eidolon-audit`, `hooks-readme-check` and `persona-lint` print PASS. `emit-agents --check` could not run: this branch has no
  `scripts/emit-agents.mjs` and no `agents/` directory.
- git behavior checked by running git 2.56 (Git for Windows) in a scratch repository, with harmless commands only: `git log --output`
  and `git diff --output` write their file; `git apply --stat --apply` and `--stat --app` apply and `--no-apply` after them does not; chained
  `-c` aliases expand (GIT_TRACE); the last `-c` definition wins, and GIT_CONFIG_COUNT entries, then GIT_CONFIG_PARAMETERS, then `-c` is
  git's order; `'\''` escapes in GIT_CONFIG_PARAMETERS are read as the scan said, and a malformed value stops git with "bogus format";
  `--work-tree=docs` and GIT_WORK_TREE read the pathspec `decisions` as `docs/decisions` from the root, and `-c core.worktree` does not;
  `git -c alias.status=... status` runs the builtin while `STATUS` takes the alias; `--outpu=` and `--outp=` are rejected by log, diff, show
  and archive and `--output-dir=` by format-patch, while checkout-index takes `--pref=` and `--p=` and bundle create takes `--q`. `git clean`,
  `git restore`, `git rebase` and `git config` were not run (they need the operator's approval here, or would change git config); their
  option parsing follows git's parse-options as described in the findings, and where a prefix was not checked the parser reads it the way
  that gates more.
- The tests ran on Windows. No assertion depends on the platform.

Open, found while testing and not part of these findings: `unset HOME`, `env -u HOME` and `env -i` drop the global config layer and are not
judged; `read HOME` and `printf -v HOME` bind HOME without being seen as an export; PowerShell `Set-Item env:HOME` and
`[Environment]::SetEnvironmentVariable('HOME', ...)` are not followed (only `$env:` assignments are); a `core.worktree` stored in the
repository config moves later commands' work tree and is not read; `--exec-path` and GIT_EXEC_PATH, which choose where git finds its dashed
programs, are not judged; the system config file's aliases are not read; commit-quality's mirror check takes only true, 1, yes and on,
while git also reads any nonzero number as true; `git stash push PATH` with no `--` and `git checkout-index -f PATH` without `--prefix` are
judged only by commit-quality's whole-command checks; and `git clone -c KEY=VALUE` stores config in the new repository unjudged.

## What would catch it earlier

A git oracle: for each subcommand and global option the guards rely on, a table of what git does with a command line (which words are
pathspecs and where they are read from, which options write a file or run a command, which config and environment variables git applies
and in what order, how aliases expand), captured once from a real git with GIT_TRACE and a file-access tracer in a scratch repository and
replayed against `gitOperations` and `shellPathFacts` on every change. Every finding here is a place where the model and git disagree: an
option that writes, an alias chain, a config scope, a work tree, a command string, an option value read as a flag, an operand read as a
revision, a pathspec read from a file.
