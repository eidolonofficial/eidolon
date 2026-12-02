# FIX: the commit-quality guard read git's arguments by exact spelling, so other spellings git accepts got past it

Date: 2026-12-01. Found by the Claude Security scan of 2026-12-01 (CLAUDE-SECURITY-20261201-220905), findings F19, F20, F23, F24,
F30, F31, F52, F71, F74, F75 and F86, each upheld by a verifier panel. Fixed in `hooks/commit-quality-guard.mjs`; the tests are in
`hooks/scan-fix-commit-quality.test.mjs`, one test per finding, named by its id.

## Symptom

Each of these commands reached git with no block and no ask, although the guard blocks or asks for the plainly spelled form. Runs of
git 2.56 in throwaway repositories confirmed the first form named for each finding (for F31, `-4f`; `-foci.skip` parsed as `-f` with a
push option, which the local test remote refused); the other spellings follow from git's own option tables (`--git-completion-helper-all`
and `-h`) and were not run one by one.

- F19: a worker with no lane (no `.claude/agent-scopes.json`, a type with no entry in it, or no `agent_type` at all) ran
  `git checkout side-hooks`, and the hook files changed with neither the lane block nor the controller's protected-file ask.
- F20: `git rebase --onto=evil HEAD` (also `--o`, `--on`, `--ont`) moved the branch to `evil`; the guard read it as `rebase HEAD` and
  compared HEAD with itself. Even the exact `git rebase --onto HEAD~1 HEAD` passed: it drops the last commit, and `HEAD...HEAD~1` is empty.
  Decoys also passed: `--onto=HEAD --no-onto side-hooks`, `-x --onto=HEAD side-hooks` (the `--onto` word is the value of `-x`),
  `--onto=side-hooks -x --onto=HEAD HEAD` and `--exe true side-hooks` each moved the hooks in git 2.56, and `--update-refs side-hooks`
  hid its upstream because the guard thought `--update-refs` takes a value.
- F23: `git config --type path include.path ../evil.cfg`, `git config set include.path ...`, `git config -f .git/config remote.origin.push
  '+refs/heads/*:refs/heads/*'` and `git config --comment x alias.ci 'commit -n'` were stored; the guard took `path`, `set`,
  `.git/config` or `x` as the key.
- F24: `git push --mirr origin`, `git -c remote.origin.mirror push origin` (a key with no value is true), `-c remote.origin.mirror=2`,
  and `git push backup` after `git remote add --mirror=push backup <url>` all mirror-pushed, deleting remote branches; so did
  `git push --repo origin --repo=backup`, where `origin` is only an option value.
- F30: `git commit -a -nC@` skipped the pre-commit hook (git reads `-nC@` as `-n -C @`); an alias `commit -nC@` could be stored; and
  `git merge`, `pull`, `rebase`, `am --no-verify`, `am -n` and `am --no-v` were not blocked at all.
- F31: `git push -4f origin main` force-pushed (confirmed), `-foci.skip` and `-fox=1` are `-f` plus a push option, `-dox=1` deleted with
  no ask, and `git send-pack` reached no push check.
- F52: `git cherry-pick evil --not HEAD` and `git cherry-pick ^HEAD evil` applied both commits of a range, the first of which changed a
  hook; the guard diffed only the tip commit and HEAD's own last commit. `git cherry-pick -s A B` also hid pick A, because the guard
  thought `-s` (and the glued-only `-S` and `--gpg-sign`) took the next word as a value.
- F71: `git checkout <sha> --` switched the tree (the lone `--` only ends the revisions), and `git checkout -f <rev> --` discarded work;
  the guard treated any `--` as a pathspec restore.
- F74: `git push --prune origin 'refs/heads/*:refs/heads/*'` deleted every remote branch with no local branch, and `--del`, `--dele`
  and `--de` deleted with no ask.
- F75: `git checkout --f`, `git clean --f`, `git switch --di main` and `git reset --h` discarded uncommitted or untracked work with no ask.
- F86: with a ref named `refs/heads/--output=DECISIONS.md`, judging `git cherry-pick HEAD..--output=DECISIONS.md` made the guard's own
  `git diff` read `--output=DECISIONS.md` as an option and overwrite the decision log while the call was still being evaluated.

## Cause

The guard compared git's arguments with fixed spellings and fixed positions, while git's option parser accepts more:

- a long option by any unambiguous prefix and with a glued `=value` (`--mirr`, `--onto=x`, `--del`, `--h`, `--no-v` for am);
- a short cluster that ends at the first option taking a value, with the rest of the word as that value (`-nC@`, `-foci.skip`), and
  digits as options (`-4f`);
- the `git config` key after a subcommand or a valued option (`set`, `--type path`, `-f file`, `--comment text`);
- a boolean config value spelled with no value or as a non-zero number;
- revision-walk options and `^rev` passed through cherry-pick and revert, which turn one pick into a range;
- a lone `--` after a checkout revision, which is not a pathspec form.

Three further causes: the whole-tree check skipped every worker on the assumption that the lane guard blocks it, but a worker with no lane
is unconstrained; a mirror or push refspec stored in the git config was never read at push time; and the guard passed a revision that
starts with a dash to its own `git diff` without `--end-of-options`.

## Fix

All in `hooks/commit-quality-guard.mjs`. Two small helpers follow git's rules: `opt` matches a long option by its whole name or any prefix
of it (git takes an unambiguous prefix and refuses an ambiguous one, and its option tables differ between versions, so every prefix
counts; no prefix of a guarded option is another option's full name), and `cluster` walks a short cluster up to the first option that
takes a value. Every existing exact-spelling check is kept and the new forms are added to it. The only commands that asked before and can
now pass are ones the old option lists misread: `git cherry-pick -s <commit>`, `git cherry-pick -S <commit>`, `git revert --gpg-sign
<commit>` and `git rebase --update-refs <upstream>` asked as unresolved because the commit was taken for an option value; they are now
compared with that commit, and ask when it changes a protected file.

- F19 (test `F19 ...`): the whole-tree check runs for every actor. A worker with a lane is still blocked by the lane guard, which runs
  first; a worker with no lane now gets the controller's ask.
- F20 (test `F20 ...`): every `--onto` word is read, with its prefixes and a glued value, and HEAD is compared with each onto commit
  itself (a two-dot diff), so an older onto commit that drops a protected change also asks. Since an `--onto` word may be another option's
  value or be cancelled by `--no-onto`, HEAD is also compared (three-dot, as for a plain rebase) with every positional, or with the
  upstream when there is none; `--update-refs` no longer hides the word after it. Known cost: a branch whose own replayed commits change a
  protected file asks on `rebase --onto` even when the result keeps those changes, and `--onto` with no upstream named or configured asks
  as unresolved (git refuses that command too).
- F23 (test `F23 ...`): every non-option word of `git config` is tested as a possible key or value, for the include, mirror, push-refspec
  and alias rules.
- F24 (test `F24 ...`): `--mirror` by prefix; `-c remote.<name>.mirror` is true unless its value reads false, no or off, or is empty or
  zero; at push time one `git config --get-regexp` reads the stored `remote.<name>.mirror` and `remote.<name>.push` keys for the remotes
  the push names, or for all remotes when it names none or carries an option that takes a value (`--repo`, `-o`, `--push-option`,
  `--exec`, `--receive-pack`, `--recurse-submodules`), since such an option can name the remote or turn a remote's name into its value. A
  stored mirror or a `+` refspec blocks, a `:` refspec asks, and a config that cannot be read asks. Known cost: in a repository that has
  any mirror remote, a push that names no remote, or uses one of those options, blocks; naming the remote plainly passes.
- F30 (test `F30 ...`): the hook-skip block walks the short cluster for commit and am, takes `--no-v` and longer prefixes, and covers
  merge, pull, am, rebase and cherry-pick as well as commit and push (cherry-pick has no `--no-verify`; git refuses it, so the block costs
  nothing). The alias rule accepts a cluster that ends in a glued value and digits in a cluster.
- F31 (test `F31 ...`): the force and delete checks walk the push cluster with `-o` as the option that takes a value; `git send-pack`
  is blocked with advice to use `git push`.
- F52 (test `F52 ...`): cherry-pick and revert ask when an option word is not one of their own (git reads those by exact name and hands
  every other one to the revision walk), or when a pick is `^rev`, `rev^@`, `rev^-` or `rev^!`. No git spawn is added. `-s`, `-S` and
  `--gpg-sign` no longer hide the pick after them.
- F71 (test `F71 ...`): checkout is a pathspec restore only when operands follow the `--`, for both the protected-file check and the
  forced-checkout ask; switch takes no pathspec, so a `--` never exempts it.
- F74 (test `F74 ...`): `--prune` and `--delete` by any prefix ask like `--delete`.
- F75 (test `F75 ...`): the discard asks take `--force` (checkout, clean, checkout-index), `--discard-changes`, `--hard`, `--merge`,
  `--keep`, `--include-untracked`, `--all` and read-tree `--reset` by any prefix, so `git stash --a` asks on a git whose stash push has
  no `--auto-advance`.
- F86 (test `F86 ...`): a revision that starts with a dash is unresolved and asks before any git call sees it, and the diff call passes
  `--end-of-options` before the revisions.

No existing test was changed. Left for files this change does not own: `hooks/lanes.mjs` lines 67 and 68 treat any `--` after a checkout
revision as a pathspec form, so a laned worker's `git checkout <rev> --` passes the lane guard (the protected-file ask from this guard
now covers it); the raw `-n` fallback in `hooks/runtime-integrity-guard.mjs` line 17 still needs letters followed by whitespace; and
`hooks/README.md` lines 68, 156 and 189 still describe the old scope (the whole-tree check for the controller only, no send-pack block,
no prune ask). Seen in this file and left for its own change, since no finding covers it: merge's list of options that take a value
holds `-S` and `--gpg-sign`, which take only a glued value, so `git merge -S a b` is judged by `b` alone.

## Verification

`hooks/scan-fix-commit-quality.test.mjs` run against the unfixed guard (a copy of `hooks/` with the guard from the base commit, 71cd118): tests 11, pass 0,
fail 11, each failing at its finding's exploit command; F86 shows DECISIONS.md rewritten to the diff listing. Against the fixed guard:
tests 11, pass 11, fail 0. Each verdict is checked by its reason text, so an ask raised for another reason does not pass a case. The
decoy cases (the decoy forms listed under F20, the `--repo` cases of F24 and the `-s` cases of F52) were found in review after the first
commit, 3daa5d3; they were added to those tests, failed against that commit's guard, and pass now. So were `git stash --a` and
`git stash --i` in F75, after the prefix minimums read from git 2.56 proved specific to that build; they failed against 22ed5be. The full
suite, `node --test "hooks/*.test.mjs" "scripts/*.test.mjs"`, gave tests 337, pass 337, fail 0, skipped 0 (326 before this change), and
selfcheck, audit, hooks-readme-check and persona-lint printed PASS. `scripts/emit-agents.mjs` does not exist in this checkout (its
CLAUDE.md lists the other gates only), so that check was not run. Not checked: a live Claude Code session, PowerShell spellings of these
commands, and whether `git send-pack` works over an https-only remote (it is blocked either way).

## What would catch it earlier

A table test that reads each guarded subcommand's options from `git <cmd> --git-completion-helper-all` and feeds every spelling git accepts
(each unambiguous prefix, the glued `=value`, a cluster ending in a glued value, a digit in a cluster) through the guard, expecting the
verdict of the plain spelling. A rule that every git call the guard makes puts `--end-of-options` before any word taken from the command.
And an actor matrix in every whole-tree test: controller, worker with a lane, worker with no lane.
