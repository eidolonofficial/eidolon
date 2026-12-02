# FIX: seven follow-up gaps in the commit-quality guard, left after the 2026-12-01 scan fixes

Date: 2026-12-02. The items were left by the automated security review of the 2026-12-01 scan fix commits and by the fixers' own notes
(`FIX-2026-12-01-scan-commit-quality.md`, `FIX-2026-12-01-scan-lanes-persona.md` F45 and F65, `FIX-2026-12-01-scan-parser-4-git.md` F83).
Fixed in `hooks/commit-quality-guard.mjs`; the tests are in `hooks/scan-close-commit-quality.test.mjs`, one test per item (two for item 3),
each named `item N: ...`. Base: 81feb6f.

## Symptom

At 81feb6f, through the wired `guard-bash.mjs` in a throwaway repository where branch `side-hooks` changes `hooks/lib.mjs`:

1. `git http-push --force <url> main`, `git http-push -D <url> main`, `git http-push <url> +main:main`, `git http-push --all <url>` and an
   alias to http-push passed with no block, although `git send-pack` blocks.
2. `git rebase -x -- --onto=side-hooks HEAD` passed, and so did the same command with `--exec`, `-s`, `--strategy`, `-X`,
   `--strategy-option`, `-C` or `--empty` before the `--`. The onto scan stopped at the `--`, but git hands that word to the option before
   it as its value and then reads `--onto=side-hooks` as an option, so the branch would move onto a commit that changes a hook. An
   abbreviated `--exe`, the cluster `-ix` and an option the guard does not list, such as `--whitespace`, already asked, by chance: the
   guard took the `--onto=...` word after the `--` for an upstream it could not resolve. Found in review of the first commit, the same
   mechanism with a control word: `git rebase -x --continue side-hooks`, `git rebase -s --abort --onto=side-hooks HEAD` and
   `git merge -m --abort side-hooks` passed, since any `--continue`, `--abort`, `--skip` or `--quit` made the guard skip the whole-tree
   check, although there it is the value of the option before it and the command runs. Found in review of the second commit, the same
   mechanism in cherry-pick and revert, whose own-option check also stopped at the first `--`: with F52's fixture (`side-two` changes a
   hook, then src), `git cherry-pick -X -- side-two --not HEAD`, `git cherry-pick --strategy -- --do-walk side-two` and
   `git revert --strategy-option -- side-two --not HEAD` passed, although git picks the whole range.
3. `git reset --hard side-hooks`, `--keep side-hooks`, `--merge side-hooks` and their prefixes asked only that the command overwrites the
   worktree; reset was not one of the whole-tree commands, so the ask never listed the protected files the reset would change. The
   prefix half of the item (`--h`, `--ha`, `--har`, `--me`, `--mer`, `--merg`, `--k`, `--ke`, `--kee`) already asked.
4. `git {checkout,side-hooks}`, `git {reset,--hard}`, `git {push,--force,origin,main}`, `git {rebase,side-hooks}` (bash expands each
   before git reads it) and PowerShell `git {checkout} side-hooks` passed with no ask.
5. `git merge -S side-hooks side-src` and `git merge --gpg-sign side-hooks side-src` passed: the guard took `side-hooks` for the key of
   `-S`, though git takes a key only glued to the option.
6. Already fixed at 81feb6f by 3daa5d3, which replaced the `true|1|yes|on` check: `-c remote.origin.mirror=2` (and `-1`, `+7`, `1k`,
   `0x10`, `010`, the `GIT_CONFIG_COUNT` and `GIT_CONFIG_PARAMETERS` forms, `--config-env`, and a stored `remote.origin.mirror = 42`)
   already blocked, and the false spellings already passed.
7. `Set-Item env:GIT_COMMON_DIR C:/x/.git; git status`, `Set-Item -Path Env:GIT_WORK_TREE -Value docs; git status`,
   `si env:HOME C:/x; git commit -m y`, the `XDG_CONFIG_HOME`, `USERPROFILE`, `HOMEDRIVE` and `HOMEPATH` forms through `New-Item`,
   `Set-Content` and `[Environment]::SetEnvironmentVariable`, `$env:GIT_WORK_TREE = 'docs'; git status`, and the old names spelled with
   a separator (`Set-Item env:\GIT_DIR ...`) passed with no block.

## Cause

The guard read these commands by lists and spellings narrower than git's and PowerShell's: the push-past-checks block named only
send-pack; the rebase onto scan and the cherry-pick and revert option check treated the first `--` as the end of the options, and any
control word as one that ends the command's work, though either may be the value of the option before it; the whole-tree list left out
reset; nothing looked for a brace in the subcommand word; merge's list of options that take a separate value held `-S` and
`--gpg-sign`; and the PowerShell setter list held only the config and git-dir names, with the env: drive spelled without a separator.

## Fix

All in `hooks/commit-quality-guard.mjs`. One line per item:

- Item 1, fixed: `git http-push` blocks with the send-pack message, naming the subcommand. Test `item 1: git http-push updates remote
  refs past every push check, so it blocks as send-pack does`.
- Item 2, fixed: a rebase, cherry-pick or revert with an option word after its first `--` returns unresolved, which asks (one helper,
  `optionAfterDashes`; fail closed: the guard does not need every valued option of every git version, since only an option word after
  a consumed `--` can be an `--onto` or a revision-walk option the checks missed). A control word skips the whole-tree check only when
  it is the first argument or follows a word that is no option, so one that may be an option's value is judged with the rest of the
  command. Test `item 2: a -- that may be the value of the rebase option before it does not hide an --onto after it`.
- Item 3, prefix half already-fixed by 7d56eff (`opt()` matches every prefix), whole-tree half fixed: reset joins the whole-tree
  commands; with `--hard`, `--merge` or `--keep` by any prefix (one helper, `RESETS_TREE`, now serves the discard ask too) HEAD is
  compared with each commit named, and a commit that changes a protected file asks with the file list. Tests `item 3: reset --hard,
  --merge and --keep ask in every prefix git accepts` and `item 3: reset --hard, --merge and --keep to another commit get the
  whole-tree protected-file ask`.
- Item 4, fixed: a subcommand word that holds a `{` asks, next to the unknown-global-option ask. Test `item 4: a git subcommand word
  that holds a brace asks, as an unknown global option does`.
- Item 5, fixed: `-S` and `--gpg-sign` left merge's list of options that take a separate value. Test `item 5: merge -S and --gpg-sign
  take only a glued value, so the word after them is a commit to merge`.
- Item 6, already-fixed by 3daa5d3 (`gitTrue` reads any value but false, no, off, empty or zeros as true); no change. Test `item 6: any
  nonzero integer is a true mirror setting, as git reads it`.
- Item 7, fixed: `GIT_COMMON_DIR`, `GIT_WORK_TREE`, `HOME`, `XDG_CONFIG_HOME`, `USERPROFILE`, `HOMEDRIVE` and `HOMEPATH` joined the
  setter list as a second list, `GIT_PLACE_ENV`, the env: drive takes an optional separator (`Env:\HOME`, `Env:/HOME`), and the block
  message names work-tree and home variables. After `Set-Item`, `New-Item`, `Set-Content` or their aliases the new names count in an
  env: path only, not in a `$env:` or `${env:` read, so `New-Item -Force "$env:USERPROFILE\x"; git status` gets no verdict from this
  guard; the old names keep their match exactly as before. Test `item 7: the PowerShell setters of GIT_COMMON_DIR, GIT_WORK_TREE and
  the home variables block when git runs in the same command`.

No existing test was changed. Besides the added blocks and asks, one verdict changes: `git merge -S <commit>` and `git merge --gpg-sign
<commit>` asked before as naming no commit; they are now compared with that commit and pass when it changes no protected file. Known
costs: a PowerShell `$env:GIT_WORK_TREE = ...` with git in the same command now blocks, as `$env:GIT_DIR = ...` already did, although
the parser can judge it; and a control word after another option (`git rebase -q --continue`) is now judged as a rebase, so it asks when
the upstream cannot be resolved or changes a protected file.

Seen while closing these items and left open, since no item covers them (each confirmed through `guard-bash.mjs` after this fix):
`git checkout -`, `git switch -` and `git rebase -` pass with no ask when `@{-1}` changes a hook, because `positionals()` drops a lone
`-`, so the `@{-1}` mapping in `treeTarget` never runs and rebase is compared with the upstream instead; `git push {-f,origin} main`
passes, since a brace group in an argument hides the force flag from the parsed words, which no longer show the quotes that decide
whether bash expands it; and `{git,checkout,side-hooks}` passes, since the parser does not see git inside a brace word. The remote
helpers (`git remote-https` and the like), which take push commands on stdin, were not checked. `hooks/README.md` was not edited and
now describes less than the code: row 5 (line 108) lacks the http-push block, reset among the compared commands, the brace ask and
the new setter names; `commit_quality` (lines 180 to 184) lacks the brace ask; `git_config` (lines 229 to 231) lacks the new names; and
`tree_commands` (line 458) still says only that reset without `--hard` is not compared.

## Verification

`hooks/scan-close-commit-quality.test.mjs` run against the unfixed guard (a copy of `hooks/` with the guard from 81feb6f): tests 8,
pass 2, fail 6; items 1, 2, 3 (whole tree), 4, 5 and 7 failed at their first exploit command, and item 3 (prefixes) and item 6 passed.
A per-command probe of both guards confirmed every listed exploit was silent before (item 3 asked with the discard reason only) and
blocks or asks now, and that the controls stay silent. The control-word cases of item 2 and the `$env:` read controls of item 7 were
added after the first commit, 507824b; against that commit's guard the test file gave tests 8, pass 6, fail 2 (items 2 and 7, at
`git rebase -x --continue side-hooks` and at the `New-Item` read). The cherry-pick and revert cases of item 2 were added after the
second commit, e5e0754; against its guard: tests 8, pass 7, fail 1 (item 2, at `git cherry-pick -X -- side-two --not HEAD`). Against
the base guard the final test file gives tests 8, pass 2, fail 6, and against the fixed guard tests 8, pass 8, fail 0. The full suite,
`node --test "hooks/*.test.mjs" "scripts/*.test.mjs"`, gave tests 625, pass 625, fail 0, skipped 0, and selfcheck, audit,
hooks-readme-check, persona-lint and `emit-agents --check` printed PASS. Not checked: a live Claude Code session, PowerShell on Linux
or macOS, and real git runs of the exploit commands (the tests never execute what the guard judges; git's handling of a `--` after an
option that takes a value follows `get_arg` in parse-options.c, and the earlier `-x --onto=HEAD side-hooks` case was confirmed in git
2.56).

## What would catch it earlier

A table of every git subcommand that updates refs on another repository (push, send-pack, http-push, the remote helpers) checked
against the block list. For each guarded subcommand, a generated case per option that takes a value, followed by `--` or a control
word and then the option or commit the guard looks for. And a rule that every list of options that take a separate value is checked
against git's own usage text
(`git merge -h` prints `--[no-]gpg-sign[=<key-id>]`, an optional value that only a glued `=` can give).
