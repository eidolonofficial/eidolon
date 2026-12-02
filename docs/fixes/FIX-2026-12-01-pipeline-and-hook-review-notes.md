# FIX: four defects an independent review found in the executor and two hooks

Date: 2026-12-01. Found by an independent review of the 0.2 executor and hook work. Fixed the same day
in `workflows/eidolon-pipeline.js`, `hooks/subagent-stop.mjs` and `hooks/starter-guard.mjs`, each with
tests that were red against the old code. Not run under a live host: every check below runs the file
the way its test harness does (fake agents for the executor, hook JSON on stdin for the hooks).

## Symptom

1. A fix round could never end GREEN when the checker had anything to say. After a fix round the
   checker (`verify:round-N`) is asked to return the findings that are still unresolved. A checker
   that returned only a note, or a should-fix, left the run at RED-SURFACE-TO-CONTROLLER, and the
   next round handed that note to the fixer as a must-fix item.
2. A docs lens got effort high. The security-lens test matched `auth` inside any word, so a lens whose
   focus read "the authored text and the author notes" was treated as a security lens.
3. A worker that handed back a JSON report was sent back once for no evidence. The executor's build
   report is a JSON object with an `evidence` field that holds command output such as
   `npm test: 12 pass`. That names no existing file and holds no backtick span, so the hook judged
   it bare.
4. The no-force-push rule in `hooks/starter-guard.mjs` let three forms through: `git push origin
   +main` (a `+` refspec), `git -C . push -f` (options between `git` and `push`) and
   `git push -fu origin main` (short flags combined). A fourth form, `bash -c "git push -f"`, passed
   as well: the flag must be followed by a space or the end of the text, and a closing quote is
   neither.

## Cause

1. `stillOpen` was the checker's returned findings with no severity filter. The checker's own
   instruction says to return "the findings that are still unresolved", so a note is returned as
   such, and any non-empty list counted as open. The review phase already kept only
   `severity === 'must-fix'` (`mustFix`); the check phase did not.
2. `SECURITY_LENS` listed `auth` as a bare substring next to whole-word-safe terms.
3. `hasEvidence` knew three shapes of evidence (a backtick span, an `Evidence:` line, a path that
   exists) and treated every message as text. A JSON report keeps its evidence inside a quoted
   field, so the `Evidence:` line test, which needs the label at the start of a line, never saw it.
4. The pattern was `\bgit\s+push\b.*\s(?:--force|-f)(?:\s|$)`: `git` and `push` had to be adjacent,
   only the exact word `-f` counted as the short flag, a `+` refspec was not looked for, and the
   flag had to end at whitespace.

## Fix

1. The executor keeps only must-fix findings in `stillOpen`, in `open` for the next round and so in
   `unresolved`. The checker's other findings (should-fix, note) are logged with `log()`, one line
   each, and recorded on that round's entry in `fixRounds` as `otherFindings`, tagged with the lens
   `verify` like the open ones. A round entry is now `{ round, fix, gatePass, stillOpen,
   otherFindings }`. The top-level result and its `returns:` line in `references/build-pipeline.md`
   are unchanged; the header comment of the script documents the new entry field. A checker finding
   with no severity at all would also be set aside, but the checker's schema requires one of the
   three values, and the review phase reads severity the same way.
2. `SECURITY_LENS` matches `auth` wherever it stands except where it goes on as `author` and not as
   `authoriz` or `authoris`: `auth(?!or(?!i[sz]))`. So `auth`, `OAuth`, `userAuth`, `auth_token`,
   `authn`, `authz`, `authenticate`, `authorize`, `authorization`, `authorisation` and `unauthorized`
   raise a lens to effort high, and `author`, `authored`, `authors`, `authorship`, `coauthored` and
   `authority` do not. The other terms are unchanged. A first version matched only `auth` as a whole
   word and four listed words; a second review found that it also dropped `oauth`, `authorize`,
   `unauthorized` and camelCase names, and the pattern above replaced it.
3. `hasEvidence` also accepts a final message that parses as a JSON object, bare or inside one code
   fence (a second review found that a fenced report, the usual way a model hands JSON back as text, was
   still sent back), whose `evidence` field is a non-empty string (whitespace alone is empty) or an
   array holding at least one non-empty string. A JSON array, a string, a number, an object in a list
   and text cut off before its closing brace are not a report, so they fall through to the old tests.
   Only that field counts in a JSON report: the gate, review and fix reports of the executor have none.
   The send-back-at-most-once rule is untouched: it reads the hook's own log, not the evidence result.
4. The rule is now a function, `forcePush()`, which the rule entry names under `test` (a rule may give
   a `test` function in place of a `pattern`). It reads each quoted string as a placeholder word, so a
   `;`, `&`, `|` or word inside quotes neither cuts a command nor counts, except a quoted flag or `+`
   refspec, which is kept as it is; it then reads the text inside each quoted string as a command of its
   own, but only where `git` opens it, so `bash -c "git push -f"` is caught and a commit message that
   mentions a push is not. It cuts the rest into simple commands at `;`, `&`, `|` and line ends, but
   not at a `>&` or `&>` redirection. A simple command forces a push when it holds `git` at its start
   or after a space, a bracket, a brace or `!` (so `env`, `nohup`, `sudo -u`, `if`, `(...)`,
   `$(...)`, `cmd /c` and PowerShell blocks do not hide it), then git's own global options only, then
   `push`, then `--force`, `--mirror`, a short flag cluster with a lower-case `f`, or a refspec that
   starts with `+`. `--force-with-lease`, with or without `--force-if-includes`, and
   `--force-if-includes` alone pass. The option alternatives are disjoint, so a long run of options
   that never reaches `push` is read in linear time.

   Two versions came before this one. The first was one regular expression that let any text sit
   between `git` and `push` and read flags case-insensitively; a second review found it blocked
   `git commit -m "feat: add push +1 support"`, `git commit -m "fix push" -F msg.txt` and
   `git log --grep push -F`, and let `git push origin main &> out.log -f` through. The second anchored
   `git` at the start of each simple command; a third review found that it let 17 forced pushes
   through that the rule at HEAD had blocked (a subshell, `if`, `env`, `nohup`, `timeout`, `sudo -u`,
   `xargs`, a brace group, `!`, `$(...)`, `nice -n` and six PowerShell forms). The function above
   blocks all of them, and quoted flags and `--mirror` as well. The file still imports nothing. Its
   shortcut line states what the rule still misses (a git alias, a variable, a quoted `git` or `push`
   word, a script file, a line break, and inside quotes a push that does not open its command) and what
   it blocks by mistake (text outside quotes that spells a forced push, such as a `#` comment or a
   heredoc line; a quoted text that holds one as a command of its own, such as `echo "git push -f"` or a commit
   message holding `; git push --force`; a PowerShell `-f` format operator on a push line). Re-run on the third
   review's 78-line corpus: 3 misses, all named in that line, and 15 lines the rule at HEAD got wrong now right.

## Verification

Run on frozen snapshots of the tree, with `node --test` on the three test files.

- The final test files run against the unchanged source of HEAD: 50 tests, 42 pass, 8 fail, one or more
  per defect. Executor: `c: a checker that returns only notes or should-fix findings resolves the round,
  and they stay visible` and `c: a checker that returns a note beside a must-fix keeps only the must-fix
  open, and only it goes to the next fixer`. Lens: `a lens gets effort high for auth as a word, authn,
  authz, authentication or authorization, and not for authored or author`. Hook: S9 and S10 (a JSON
  report with evidence text was sent back). Guard: G1b (the `+` refspec, the options between, the
  combined flags, the quoted form and the redirection), G1c (it holds `git push && rm -f x`, which the
  old pattern blocked) and G6 (the shortcut line).
- The underscore cases of the lens test (`auth_token`, `user_auth`, `auth_check`, `authz_policy`,
  `authentication_flow`) were checked against the first version of the change, which used the regex
  word boundary: that version matches none of them, and the old substring and the final pattern match
  all of them.
- S11 passes before and after on purpose: a JSON report with an empty, missing or non-text evidence
  field, and text that is not a JSON object, is sent back once and then left alone, so the new test does
  not accept too much. G1c also holds the near misses that must stay quiet (a lease, a lone
  `--force-if-includes`, `git fetch -f`, `git -c push.default=simple fetch -f`, `git push origin
  feature+x`, `git push && chmod +x run.sh`, `git push origin "rel-$(date +%F)"`).
- After the change the three files pass. G6 also fires eight commands its shortcut line says are
  missed and five it says are blocked, so the line cannot drift from the rule.
- The third review's cases, added to G1b: the 17 forced pushes behind a wrapper, a keyword, a group,
  a substitution or a PowerShell block, `git push origin "--force"`, `git push '-f' origin main` and
  `git push --mirror backup`. Each failed against the second version and passes against the final one.
  S9 also holds a compact and a pretty JSON report inside a code fence, and S11 a fenced report with no
  evidence, which is still sent back once. A 100,000-character run of git options that never reaches
  `push` is read in under 2 ms.
- The second review's cases, added to G1b and G1c: `git push origin main &> out.log -f`, `&>>`, a quoted
  `;` or `|` before `--force`, an assignment or `sudo` in front, a path to git and `Git` are blocked;
  the commit and log lines above, `git push origin main |& tee log -f` (the `-f` is tee's),
  `git stash push -m wip`, `git lfs push origin main --all`, `git remote set-url --push origin x` and
  `mygit push -f` pass. The final test file run against the starter guard at HEAD fails G1b, G1c and
  G6, and passes against the function.
- The lens test also lists `OAuth flow`, `authenticate users`, `authorize the request`, `authorized`,
  `unauthorized access`, `authorisation`, `userAuth middleware`, `AuthToken`, `auth0` and
  `authorizations` as security lenses; it fails against the first version and passes against the final
  pattern.

Not verified: a live Workflow run, and a live SubagentStop or PreToolUse event under a host. Whether the
host passes a worker's JSON report whole in `last_assistant_message` is not checked here; the existing
known limit of that field (a report handed back through SubagentHandback may arrive as closing text
only) is unchanged.

## What would catch it earlier

A phase that filters on severity in one place gets the same filter in every place it reads findings:
the check phase was written after the review phase and copied its loop, not its filter. A test for a
word-list regex lists the words that must not match next to the ones that must, underscores included.
A guard rule's test lists the near misses it must let through and the evasions it must catch, in one
table.
