# FIX: the write lanes and the worker seat net missed git spellings, a /tmp link and a planted scratch name

Date: 2026-12-01. Found by a Claude Security scan (CLAUDE-SECURITY-20261201-220905); each finding was upheld by an
independent verifier panel. Fixed the same day in `hooks/lanes.mjs` and `hooks/persona-conduct-guard.mjs`, test first:
one test per finding in `hooks/scan-fix-lanes-persona.test.mjs`, each named after its finding id. All eight failed
before the fix and pass after it. No existing test changed.

The scan read the branch `claude/eidolon-agent-swarm-plan-a250f5` at 2a6a57a. The worktree for this fix started at
main (71cd118), which predates that code (no `GIT_SWEEP`, no `shellChangesSeat`, no `scripts/emit-agents.mjs`), so it
was fast-forwarded to 2a6a57a before any change.

## Symptom

Every case below is a worker's tool call that the guard the finding names let through.

- F18: `git checkout <rev> --`, with nothing after `--`, passed the lane of a laned worker. Git reads it as a switch
  of the whole tree.
- F45: `git reset --ha HEAD~20` passed the lane. Git takes an unambiguous prefix of a long option, so `--ha` is
  `--hard`. The worker seat net happened to block it, under its own label; nothing asks the controller.
- F89: `git checkout main`, run where a file named `main` exists (`.eidolon/scratch/main`, which any lane may
  write), passed as a restore of that file. Git switches to a lone operand that names a revision whatever files
  exist.
- F90: `git bisect start HEAD HEAD~30`, `git sparse-checkout set docs` and `git submodule update` passed the lane.
- F53: with `/tmp/p` a link to the project, a laned worker's Write to `/tmp/p/.claude/agent-scopes.json`,
  `/tmp/p/docs/decisions/x.md` or any other project file passed as scratch, and so did `rm -f /tmp/p/docs/*.md` and
  an inline body that writes `/tmp/p/docs/new.md`. The worker could rewrite its own lane.
- F92: a link planted at the temp scratch name `<tmp>/eidolon-scratch-<12 hex>` moved that scratch root to the
  link's target, so every worker write under the target (the project root, or another account's folder) passed, and
  SubagentStart handed the planted path to every worker.
- F65: `git {clean,-fdx}`, `{git,clean,-fdx}`, `git {stash,-a}` and `{,git} clean -fdx` passed the worker seat net.
  bash expands each to a sweep that deletes the ignored seat `.claude/active-persona.json`.
- F77: a worker's Write or Edit of `.claude/./active-persona.json`, `.claude//active-persona.json`,
  `.claude/x/../active-persona.json`, and on Windows and macOS `.claude/Active-Persona.json` (Windows also
  `.claude/active-persona.json.`), passed. Each opens the shared controller seat.

## Cause

- `rewritesTree` in `hooks/lanes.mjs` treated any `checkout` with `--` as a pathspec restore (F18), matched only the
  whole words `--hard`, `--merge` and `--keep` (F45), counted a lone checkout operand as a revision only when no file
  had its name (F89), and did not list bisect, sparse-checkout or submodule update (F90).
- `scratch()` accepted any given path that started with the literal `/tmp/` without resolving it (F53), and resolved
  the temp scratch root through whatever sat at its predictable name, so a link there became the allow prefix (F92).
  `scratchRoots` handed that name out without looking at it.
- `shellChangesSeat` in `hooks/persona-conduct-guard.mjs` read the words as written, and bash expands braces before
  git reads them (F65).
- The worker seat block for Write and Edit compared the raw `file_path` with a case-sensitive regex, while the shell
  route already compared canonical paths (F77).

## Fix

`hooks/lanes.mjs`:

- F18: a path after `--` makes a restore, judged by its path facts as before; `checkout <rev> --` with nothing after
  it is a switch and blocks.
- F45: a reset blocks on every unambiguous prefix of `--hard`, `--merge` and `--keep` (`--h`, `--ha`, `--me`, `--k`,
  ...), the list `GIT_SWEEP` already used.
- F89: a checkout with one operand and no `--` is a switch whatever files exist. This fails closed: a worker that
  restores a file names it after `--` (`git checkout -- src/a.ts`), and the block message says so.
- F90: `bisect` blocks except `log`, `view`, `visualize`, `terms` and `help`; `sparse-checkout` blocks except `list`
  and `check-rules`; `submodule update` blocks.
- F18, F89, F90, spelled with braces: bash expands a brace group before git reads it, so `git {checkout,main}`,
  `git {switch,main}` and `git {merge,x}` are the commands above. A subcommand word that holds `{`, and a submodule
  verb that holds one, block as unknown.
- F53: `scratch(path, root)` decides on the canonical path alone, against the canonical `/tmp`, the canonical OS temp
  directory and the temp scratch root. A path outside the root that resolves into the project is not scratch, so it
  blocks as a write outside the project root, even inside the lane: other guards read such a path as outside the
  root, and the worker can name the in-project path instead. A glob's literal prefix is read in its real spelling.
- F92: `scratchRoots` hands out the temp scratch name only while it is absent or a real directory (not a link) that
  this account owns (the owner check runs where `process.getuid` exists); otherwise the in-project
  `.eidolon/scratch` stands in for it, for the lane and for SubagentStart. `scratch()` joins the canonical temp
  directory with the name instead of resolving the name, so a link planted after the check still does not move the
  root.

`hooks/persona-conduct-guard.mjs`:

- F65: a bash command with a brace group outside quotes is judged a second time as bash expands it (comma lists and
  the sequences `{a..e}`, `{1..9}`), with every check the seat net makes. Words are split where bash splits them, at
  whitespace outside quotes and not after a backslash, so `git {clean,-fdx,-e,"a b"}` and `git {clean,-fdx,-e,a\ b}`
  keep the group whole. bash expands no brace inside quotes, so those do not expand: code, JSON and text in quotes
  neither multiply nor fail closed. A nested shell would expand them (`bash -c "git {clean,-fdx}"`), so the sweep
  pattern alone also reads the command with each brace and comma inside quotes made a space, a reading that never
  grows. The expansion only adds blocks. It fails closed when a word expands past 256 words or a megabyte of work, or
  when the command gains more than 256 words in all: each added word is a path the parser looks up on disk.
  Measured in the evaluator: without the 256-word bound (a0ed4ad) 2000 groups (`git status src/{a,b}.ts ...`) took
  3.8 seconds, against 30 milliseconds before the fix and after it; with quoted groups expanding too (9646e39) a 1 KB
  quoted `echo` of 7 groups took 52 seconds and quoted inline code and JSON were blocked, against under 20
  milliseconds and no block now.
- F77: a worker's Write or Edit blocks when its canonical target (`rawTarget`) is the canonical seat path, both folded
  by one shared `fold`: lowercase on Windows and macOS, and on Windows without a trailing dot or space. The raw regex
  stays as an extra check. The shell route uses the same `fold`, so it now folds case on macOS too.

Still open, in files outside this fix (each finding above is closed at the guard it names; these are the parts its
recommendation put elsewhere):

- `hooks/commit-quality-guard.mjs` (F45): the controller's discard ask matches only `--hard`, `--merge` and `--keep`
  whole, and the whole-tree check leaves out `reset <rev>`. (F65): a git subcommand word that is not a plain name,
  such as `{clean,-fdx}`, could ask as an unknown global option does.
- The lane reads git only where the parser finds it, so `{git,checkout,main}` (git itself inside the group) is not seen
  as git, and `git reset {--hard,HEAD~5}` is not read as a hard reset. The worker seat net blocks the second for
  every worker; the first switches the tree. Catching it in the lane takes the brace reading in the shell parser
  (`hooks/shell-operation.mjs`).
- `hooks/README.md`: the lane row and the "Write lanes" block do not yet name bisect, sparse-checkout, submodule
  update, the abbreviated reset modes, the lone-operand checkout rule, the canonical scratch decision or the temp
  scratch root's fallback.
- `hooks/lib.mjs`: `withoutMessage` takes 18 to 25 seconds on a 200 KB command made of brace groups (`git ` +
  `{a,` x 50000 + `}` x 50000, or `git ` + `{,` x 100000), before and after this fix, and `guard-bash.mjs` hits a
  60 second limit on both. Whether a hook that times out lets the call through depends on the host.

## Verification

- The tests, one per finding, in `hooks/scan-fix-lanes-persona.test.mjs`:
  - F18 "a laned worker's git checkout <rev> -- with nothing after -- switches the whole tree and is blocked"
  - F45 "a laned worker's abbreviated reset mode is the whole-tree reset it abbreviates, and the lane guard says so"
  - F89 "a laned worker's git checkout <name> is a switch even when a file has that name"
  - F90 "a laned worker's git bisect, sparse-checkout and submodule update rewrite the tree and are blocked; their
    read-only forms pass"
  - F53 "a laned worker cannot write into the project through a /tmp link: scratch is decided on the canonical path"
  - F92 "a link at the predictable temp scratch name is not trusted: no lane exception, and SubagentStart does not
    hand it out"
  - F65 "a worker's brace-spelled git sweep is read as bash expands it, so it cannot clear the controller seat"
  - F77 "a worker's Write or Edit of the seat under another spelling of its path is blocked"
- `node --test hooks/scan-fix-lanes-persona.test.mjs` before the fix: tests 8, pass 0, fail 8 (F45 failed on the
  label: the seat net blocked, the lane did not). After: tests 8, pass 8, fail 0, skipped 0.
- A review of the first commit (a0ed4ad) found three more spellings: a quoted or escaped space inside the group
  (F65), a brace-spelled subcommand (F18, F89) and a brace-spelled submodule verb (F90). Their cases went into the
  same tests, which failed against a0ed4ad's hooks (tests 8, pass 5, fail 3) and pass after the second commit.
- A review of the second commit (9646e39) found that a quoted argument, now one word, expanded groups bash leaves
  alone: false blocks and a stall. Quoted inline code, a nested JSON body, a heredoc with apostrophes and a quoted
  `echo` went into the F65 test's allowed list, which failed against 9646e39's hooks and passes after the fourth
  commit.
- Full suite on Windows (`node --test "hooks/*.test.mjs" "scripts/*.test.mjs"`): tests 529, pass 529, fail 0, cancelled 0,
  skipped 0. Before the fix, on the same base: tests 521, pass 521, fail 0, skipped 0.
- Gates: `node scripts/selfcheck.mjs`, `node scripts/eidolon-audit.mjs`, `node scripts/hooks-readme-check.mjs`,
  `node scripts/persona-lint.mjs references/personas/*.md` (17 files) and `node scripts/emit-agents.mjs --check` each
  print PASS.
- Ran on Windows only. The tests give Linux and macOS their own assertions where the systems differ (the case and
  trailing-dot spellings of F77, and the F53 fixture, which sits under `/var/tmp` there so that `/tmp` stays scratch),
  but those branches were not run here.
- Not tested: a temp scratch directory owned by another account (it needs a second account).

## What would catch it earlier

Each of these is a second spelling of a case the guard already knew: an option git abbreviates, an operand git reads
two ways, a path a link resolves elsewhere, a word the shell rewrites, a name the volume folds. A guard that judges a
path or a git command should read it the way the program that runs it does (canonical paths, git's own option and
operand rules, the shell's expansion), and a test for each known spelling should name the spellings that reach the
same place.
