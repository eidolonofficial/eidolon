# FIX: the lanes and the worker seat net still misread a dangling link, git in brace groups, quoted groups and checkout operands

Date: 2026-12-02. Eight follow-up items left by the automated security review of the 2026-12-01 scan fixes and by the
fixers' own notes (`FIX-2026-12-01-scan-lanes-persona.md`, `FIX-2026-12-01-scan-parser-4-git.md`). Fixed in
`hooks/lanes.mjs`, `hooks/persona-conduct-guard.mjs` and `hooks/subagent-start.mjs`, test first: one test per item in
`hooks/scan-close-lanes-persona.test.mjs`, each named after its item. All eight failed before the fix and pass after it.
The fixes and tests of the 2026-12-01 records are kept.

The worktree for this fix started at main (71cd118); it was fast-forwarded to `claude/eidolon-agent-swarm-plan-a250f5` at
81feb6f before any change.

## Symptom

Every case below is a worker's tool call that the named guard let through, or text it printed wrong.

1. A dangling link in a scratch root (a link whose target is not there yet) passed the lane as scratch: a laned worker's
   `echo x > <temp scratch root>/planted`, with `planted` a link to `docs/planted`, would create that file in the project.
2. `git submodule foreach`, `deinit`, `add`, `absorbgitdirs`, `set-url`, `sync`, `init` and `set-branch` passed the lane of
   a laned worker; only `update` blocked (`foreach` got the runtime guard's ask).
3. `{git,checkout,main}`, `{,git} checkout main`, `{git,stash}`, `git reset {--hard,x}` and `git reset --h{ard,}` passed the
   lane: git hidden in a brace word was not seen, and a reset mode inside a group was not read.
4. `git {$(echo cl)ean,x} -fdx .`, its backtick spelling, `git {clean,$(echo .)} -fdx`, `git {clean,${x}} -fdx .` and
   `echo "$(git c{lean,lean} -fdx .)"` passed the worker seat net. Each runs `git clean` over the whole tree, which deletes
   the ignored seat `.claude/active-persona.json`.
5. `bash -c "git cl{ean,ean} -fdx ."`, `sh -c 'git c{l,x}ean -fdx .'`, `eval "git cl{ean,ean} -fdx ."` and
   `bash -c "git re{set,x} --hard"` passed the worker seat net.
6. `echo x # it's` on one line, `git c{lean,lean} -fdx .` on the next and `echo y # that's` after it passed the worker seat
   net, and so did the same sweep between two heredocs whose bodies hold an apostrophe. A worker with no lane met no other
   guard.
7. A laned worker's `git -C src --work-tree=wt checkout main a.ts`, with `src/main` and `src/a.ts` present and `src/wt`
   holding neither, was not read as a possible switch (only the moved work tree's ask remained), and
   `git -C src -c core.worktree=wt checkout main a.ts` passed silently.
8. SubagentStart printed the in-project scratch root twice ("X/ and X/") when the temp scratch root fell back to it.

## Cause

1. `scratch()` in `hooks/lanes.mjs` resolved a path with `canonicalPath`, which appends the absent tail unchanged, so a link
   in that tail was judged by its spelling, not by where the write lands.
2. `rewritesTree` listed `submodule update` alone.
3. The lane matched git only where the parser finds it as the first word, and looked for a brace in the subcommand alone.
4. `shellRead` in `hooks/persona-conduct-guard.mjs` cut words at every blank, inside a `$( )` too, and `expandWord` matched
   the innermost `{...}` with a regex that stopped at the brace of a `${ }`, so these groups were never expanded.
5. A quoted group reached only `GIT_SWEEP`, on a reading with each quoted brace and comma made a blank, which splits the
   joined word a nested shell would form.
6. `shellRead` read the apostrophe of a comment or a heredoc body as a quote, so the group after it looked quoted.
7. `rewritesTree` judged a checkout operand a path when a file of that name existed in `op.cwd`, but git reads pathspecs in
   the work tree, which `--work-tree`, `GIT_WORK_TREE` and `core.worktree` move, and `gitOperations` does not report it.
8. `hooks/subagent-start.mjs` printed `scratch.project` and `scratch.temp` without noticing they were the same path.

## Fix

One line per item: its status, what changed, and its test in `hooks/scan-close-lanes-persona.test.mjs`.

1. Fixed: `scratch()` decides on `linkedPath`, which checks every absent component with `lstat` and follows a link there to
   its target (eight links deep; a deeper chain is no scratch). Test "item 1: a dangling link in a scratch root is judged
   where it leads, so a laned worker cannot write through it".
2. Fixed: `submodule` joins the read-only table, so only `status`, `summary` and no verb pass. Test "item 2: a laned
   worker's git submodule passes only its read-only verbs".
3. Fixed: the lane also reads git from the command's brace readings (`braceReadings`, exported by
   `persona-conduct-guard.mjs`, the same readings the seat net judges): as bash expands it and, where braces stay as written,
   with those braces made blanks and with every word expanded, so a line after a `<<` that opens no heredoc
   (`echo $((1<<2))`) is read too. A reading that cannot be made, or a bash reading the parser cannot read that still names
   git, blocks as unknown; a parse error of the two approximate readings is skipped. `rewritesTree` also treats a brace group
   in an argument of reset, checkout, stash, bisect, sparse-checkout or submodule as unknown. Test "item 3: a laned worker's
   git spelled with brace groups is read as bash expands it, and a group it cannot read fails closed".
4. Fixed: `expandWord` expands in bash's order (the first `{` whose matching `}` closes a comma list or a sequence at its own
   level, each part in turn, then the rest of the word) and reads a quoted span, a backslash escape and a `${ }` as one unit,
   so `{clean,${x}}` expands. A word that holds a `$( )` or a backtick and a brace, or whose braces do not pair up, while the
   command holds an unquoted group, fails closed. Test "item 4: a brace group joined to a substitution, a backtick body or a
   parameter expansion is expanded as bash does or refused".
5. Fixed: a command whose braces the bash reading leaves as written is also judged, with every check the seat net makes, as
   a shell that reads the text again would see it (`everyWord`: quotes and backslashes dropped, the text cut at blanks and
   at `; & | ( ) < >` and backticks, every group expanded), bounded like the bash reading and refused past the bound. Test
   "item 5: a brace group inside quotes is also read as a nested shell would expand it, joined words included".
6. Fixed: `shellRead` reads a comment, to the end of its line, and a heredoc body, to its delimiter line, as text whose
   quotes change nothing and whose braces bash does not expand. The flat reading now gets the full seat check, and the
   every-word reading of item 5 covers whatever the quote state may still hide. Test "item 6: quotes the brace reading cannot
   follow, in a comment or a heredoc body, do not hide a group".
7. Fixed: `rewritesTree` no longer looks on disk. The lane cannot see the work tree git reads operands from, so any checkout
   operand before `--` may name a revision, and a laned worker names restored files after `--`, as the block message says.
   Test "item 7: a laned worker's checkout operand may name a revision wherever git reads it, so a moved work tree cannot
   pass a switch as a restore".
8. Fixed: SubagentStart names each distinct scratch root once ("One scratch root is always writable" when the two are the
   same). Test "item 8: SubagentStart names the in-project scratch root once when the temp root falls back to it".

Behavior changes for workers: a laned worker's `git checkout a b` with no `--` now blocks even when both are files (name
them after `--`); a command with a brace group joined to a `$( )` or a backtick in one word is refused; and so is a
command whose quoted text holds groups that would expand past 256 words, such as an inline JSON array of nine or more
two-key objects (write the data to a file and pass the file). Item 7 is closed by failing closed: before the fix those
commands got an ask or nothing on what git reads as a restore, not a proven switch.

Still open, outside these items:

- `gitOperations` in `hooks/shell-operation.mjs` reports no git command inside a `bash -c` body or a heredoc fed to `bash`,
  even with no braces, so the lane cannot judge one. Observed: `bash -c 'git switch main'`, `bash -c 'git checkout main;
  true'`, `bash -c 'git merge x'` and `bash <<'EOF'` with `git checkout main` as its body get only the runtime guard's ask,
  for workers with and without a lane. The seat net blocks only a form whose closing quote is glued to a checkout or reset
  word (`bash -c 'git checkout main'`), because a quote in a pathspec fails closed.
- `git $(echo cl)ean -fdx .` and `git cl${a}ean -fdx .` pass the seat net with no braces at all: a substitution or a
  variable inside a git word is not read. A brace group can no longer hide more than these spellings do.

No existing test changed.

## Verification

- `node --test hooks/scan-close-lanes-persona.test.mjs` before the fix: tests 8, pass 0, fail 8. After: tests 8, pass 8,
  fail 0, skipped 0. A first version of item 4's fail-closed rule refused a heredoc or a comment that holds a group in
  backticks; item 6's silent cases now pin that down for workers with and without a lane. A review of that version found
  that the lane read only the bash reading, so text it leaves as written after a `<<` that opens no heredoc was not read for
  git; that case went into item 3's test, which failed against that version and passes now.
- Full suite on Windows (`node --test "hooks/*.test.mjs" "scripts/*.test.mjs"`): tests 625, pass 625, fail 0, cancelled 0,
  skipped 0.
- Gates: `node scripts/selfcheck.mjs`, `node scripts/eidolon-audit.mjs`, `node scripts/hooks-readme-check.mjs`,
  `node scripts/persona-lint.mjs references/personas/*.md` and `node scripts/emit-agents.mjs --check` each print PASS.
- Timed in process, the seat net and the lane stay under 400 ms on hostile inputs: a quoted product of 2^20 words, a group
  of 200000 commas, groups nested 3000 deep, a `${ }` nested 100000 deep, 50000 heredoc operators on one line and a
  220 KB comment.
- Ran on Windows only. The tests give no system its own branch: the links are junctions on Windows and directory links
  elsewhere, and their targets need not exist.

## What would catch it earlier

Each item is a reading that stopped short of the program it models: a link judged by its spelling, a verb list that named
one verb, a word split where bash does not split it, a quote bash does not read as one, a file looked up where git does not
look. A guard that reads a command should use the units the shell and git use, and where it cannot (a moved work tree, a
group joined to a substitution, a group past the bound) it should fail closed instead of guessing from what is on disk.
