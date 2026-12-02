# FIX: the installer, update check, emitter, post-commit hook and find-skills reach trusted what a repository or another account supplies

Date: 2026-12-01. Found by a Claude Security scan of the 0.2 branch at 9f44eda (F84, F95, F69 with F139, F93,
F54, F68 with F116, F87 with F132, and F88), each upheld by a verifier panel. Fixed the same day on top of
2a6a57a, test first: `scripts/scan-fix-scripts.test.mjs`, one or more tests per finding, named after it.

## Symptom

- F84 (LOW): `install.mjs --guards` wired `guard-write.mjs` (PreToolUse) and `post-tool-entry.mjs`
  (PostToolUse) for `Write|Edit` only. A NotebookEdit call, and a MultiEdit call on a host that offers it,
  reached no lane, hard-link, append-only, settings or hook-file check.
- F95 (LOW): the install preview printed the target repository's CLAUDE.md and .gitignore text, the file
  names under its `.claude/skills/eidolon/` and the deny rules of its settings exactly as read, so the
  repository could send the terminal escape sequences: an OSC 52 clipboard write, or lines erased from the
  preview that the person reads before approving.
- F69 (LOW) with F139: the update check kept its cache at a fixed name in the OS temp folder, which every
  account can write on Linux. It trusted any truthy version, a `checkedAt` with no upper bound and any url,
  so another local user could plant a fake update that never expires, with instructions and escape
  sequences in the line the agent reads, or hide every real one. A FIFO at that name blocked the check, a
  large file was read whole, and the write followed a link planted there.
- F93 (LOW): `parseVersion` ran an unanchored pattern over the whole cached version. A long run of digits
  takes quadratic time, so a Hearth door's check (which skips the bundled path) could spin for minutes.
- F54 (MEDIUM): `emit-agents.mjs` wrote each agent file with `writeFileSync`, which follows a link. A
  checkout that ships `agents/x.md -> ../.git/config` (or `agents/` itself as a link) had repository bytes
  written over `.git/config` when the hire flow ran the emitter on it, and `--check` read back through the
  same link and printed PASS.
- F68 (MEDIUM) with F116: `skill-scout` reads SKILL.md pages that anyone can publish and held `Read` beside
  `WebFetch`: an injected page could have it read a local secret and send it out in a URL.
- F87 (LOW) with F132: `memory-sync.post-commit.sh` wrote its sentinel with a shell redirect and appended
  its log the same way. A checkout that carries `.claude/.memory-synced-head`, the log or `.claude` itself
  as a link had the user's next commit overwrite the link's target.
- F88 (LOW): the find-skills procedure installed a found plugin or skill from whatever its head was at
  install time, after a question built from the SKILL.md description only, although a plugin's hooks load
  for everyone who installs it.

## Cause

Each spot trusted something it had not checked: the matcher listed the file tools of an older host, the
preview printed text the way the terminal receives it, the cache took a shared path and any field, the
version parser any length, the emitter and the hook a path that a checkout can turn into a link, the scout a
tool its brief never needed, and the install a branch head that nobody had reviewed.

## Fix

- F84, the installer half: `scripts/install.mjs` wires both write hooks for
  `Write|Edit|MultiEdit|NotebookEdit`, and the two wiring rows of `hooks/README.md` say so. The hooks
  themselves are the other half and another fixer's files: at 2a6a57a, `guard-write.mjs` and
  `post-tool-entry.mjs` return no verdict for either tool (exit 0, no output, for a worker's NotebookEdit
  outside its lane and a MultiEdit of `.claude/settings.json`), so the wiring changes nothing a person sees
  until that half reads `notebook_path` and fails closed on a file tool it cannot model. Three existing
  assertions pinned the old matcher and now name the new one; nothing else in them changed:
  `scripts/install.test.mjs` "--guards: a project install writes the Claude skill, hooks and instructions
  only" and "I5 --guards: reinstall replaces owned hook groups in place and leaves foreign entries alone",
  and `hooks/pipeline-2026-10-13.test.mjs` "N5 an install with the guards wires every hook in the exec form,
  with the PowerShell deny mirrors". Test: "F84 --guards sends Write, Edit, MultiEdit and NotebookEdit to
  the write guard before the call and to the entry after it".
- F95: one function, `visible`, sits at the print boundary of `install.mjs`. Every line the CLI prints goes
  through it (the preview header and notes, each path, the file lists, the text or diff, the JSON result of
  an apply, the error), and so do the two messages an apply prints about a stale lock and a stale staging
  folder, whose name a checkout can carry. It writes each C0 control but tab and line feed, DEL and each C1
  control as a `\u00XX` escape, which is also a valid JSON escape, and drops a CR that ends a line. Test:
  "F95 the install preview shows the target repository text and names with their control characters
  escaped".
- F69 with F139: the default cache is `eidolon/update-check.json` under `$XDG_CACHE_HOME` when it is
  absolute, else under `~/.cache`; `EIDOLON_UPDATE_CACHE` still replaces it. An entry is taken only from a
  regular file: `lstat` refuses a link on every system, the open adds `O_NOFOLLOW` and `O_NONBLOCK` where
  the system has them (a FIFO then opens at once and fails the regular-file check), and `fstat` caps the size
  at 4 KB and, where the system records an owner, requires the current user. The entry needs a `checkedAt`
  that is a finite number, not later than now and less than a day old, a plain `x.y.z` version (and bundled
  version, for the skill's own check), and a url of printable ASCII with no space, at most 512 characters.
  The write goes to a new temp file opened with `wx` and renamed into place, and the temp file is removed
  when anything fails. Tests: "F69 the update check never reads a cache file planted in the shared temp
  folder", "F69 a cache entry is trusted only when every field the check compares or prints has the shape
  the check writes", "F69 and F139 the cache is never read or written through a link, and a FIFO in its
  place cannot stall the check".
- F93: `parseVersion` reads the first 64 characters of its input. The input is bounded rather than the
  pattern anchored, so a tag such as `Hearth 2.0.0` still parses. The anchored shape check above now applies
  to the cached version on both paths. Test: "F93 a long run of digits in a version cannot stall the update
  check".
- F54: `emit-agents.mjs` checks `agents/` and each entry in it with `lstat`. A link, a dangling one
  included, is refused before anything is written, with a FAIL line that names it, and `checkAgents`
  reports it instead of reading through it, so `--check` and selfcheck fail too. Test: "F54 the emitter
  refuses a linked agents/ folder or a linked file in it, and writes nothing through either".
- F68 with F116: `references/agents/skill-scout.md` lists `WebSearch, WebFetch` and nothing else, its rails
  say why, and `agents/skill-scout.md` was regenerated by `node scripts/emit-agents.mjs`.
  `references/find-skills-reach.md` now says that the scout's report is untrusted data that the controller
  checks at the source. Test: "F68 the skill scout, which reads text anyone can publish, holds no tool that
  reads local files or runs a command".
- F87 with F132: before it writes anything, the hook refuses on stderr when `.claude`, the log, the
  sentinel or the lock is a symbolic link (Git for Windows' sh reports a junction and a file symlink as one;
  checked on this machine), and it writes the sentinel to a `mktemp` file that it renames into place. Test:
  "F87 the post-commit hook refuses a linked .claude folder, sentinel or log, and writes nothing through it".
- F88: in `references/find-skills-reach.md` the scout returns the commit it read, and the controller reads
  the candidate again at that commit. The question now shows the commit and a "Runs on install" line:
  `hooks/hooks.json` or a hooks key, `.mcp.json` or an mcpServers key, `bin/`, scripts, and other files that
  run. A candidate whose list cannot be read is not offered. The install is pinned: a checkout of the
  approved SHA, checked with `git rev-parse HEAD`, never `OWNER/REPO` at its head. What runs is listed again
  just before the install, and a change stops it. A plugin is installed only from the pinned checkout,
  through the local-path form the platform contract records; where no such route exists, the install
  stops. Two fire drills cover it. The scout's candidate block gained a `commit` field. Test: "F88 a found
  skill or plugin is installed only at the commit the person approved, after the question showed what it
  runs".

## Verification

- Red, at 2a6a57a on Windows 11 with Node 24.22.1: 9 of the 10 new tests fail, each on its exploit. The
  matcher leaves out MultiEdit; ESC reaches the preview; the CLI prints `UPDATE AVAILABLE` with the planted
  text; a `checkedAt` in the future is trusted; the F93 child is killed at 30 s (ETIMEDOUT); the emitter
  prints PASS through a junction at `agents/`; `Read` is listed; the question has no Commit line; and the
  hook prints no refusal for a junction at `.claude`. The tenth, the F69 and F139 link and FIFO test, takes
  its Windows branch on Windows: a junction in place of the cache file, which the old code also left alone.
  Its Linux and macOS branch is the red one.
- The Linux and macOS branches on this Windows machine, where file symlinks are allowed: a copy of the test
  file with the platform switch forced to Linux and macOS, run against an export of 2a6a57a, fails the F69
  and F139 link case (the link was read: `[0, '9.9.9']`). It also fails the F54 file and dangling links
  (PASS through the link) and the F87 sentinel link (no refusal), with the folder steps taken out so those
  steps run on their own. Against the fixed tree, all pass. The FIFO step and the file name with ESC need
  Linux or macOS and did not run here: not verified.
- Green: the 10 new tests pass, and the full suite and gates are quoted in the commit report.

## What would catch it earlier

`scripts/scan-fix-scripts.test.mjs` keeps each exploit as a test. Four rules for new code: text from a
target repository reaches the terminal only through an escape function; a path a checkout can carry is
checked with `lstat` before a write; a cache lives in a folder of the person who runs the check; and an
agent that reads text from the web holds no tool that reads local files.

## Left open

- F68: WebFetch is not scoped to github.com and raw.githubusercontent.com. The platform contract records
  no domain-scoped entry for an agent's tools line, and it records that a scoped `disallowedTools` entry
  removes the whole tool, so a scoped entry would be a guess about the host. With `Read` gone, the scout
  holds no local data to send.
- F88: the contract records no pinned form of `claude plugin marketplace add OWNER/REPO`, so a plugin goes
  in only from a pinned local checkout through the in-session `/plugin marketplace add PATH`, which the
  person types. The procedure was not run against a real plugin. The token-economy installs in
  `references/token-economy.md` follow the same pin-and-review rule, and that file has another owner.
- F84: the hook half (`guard-write.mjs`, the write evaluators, `post-tool-entry.mjs`) and a Known gaps line
  in `hooks/README.md` belong to the fixer who owns `hooks/`.
- F69: the owner check runs only where the system records an owner, so not on Windows, where the cache
  folder is per user anyway. No test exercises it, because that needs a second account.
- Not a finding, noted: `emit-agents.mjs` still reads `references/personas/` and `references/agents/`
  through a link. A link there copies outside bytes into the project's own `agents/` folder, which stays
  inside the project.

## Addendum: a home folder the system cannot name, and the Linux run

Added on 2026-12-01, after a review of 419f222.

- The F69 fix put the default cache under the home folder. `os.homedir()` throws when HOME is unset and the
  account has no entry, as in some containers. The call sat in a default parameter outside every try, so
  the check could throw where the temp folder never did. With no home folder there is now no cache, and the
  check still answers from the network (458aabf). Test: "F69 with no home folder the system can name, the
  check runs without a cache instead of throwing". Under the same stub, the check at 419f222 throws "no home
  folder".
- Linux, run natively: WSL2 (Linux 6.18, Node 24.15.0), on exports of 458aabf and 2a6a57a. On 458aabf, the
  11 tests of the new file and the 10 of `scripts/check-updates.test.mjs` pass, 0 skipped. That run is the
  first to execute the FIFO step, the file name with ESC, the file and dangling links, and the `O_NOFOLLOW`,
  `O_NONBLOCK` and owner paths of the cache read. On 2a6a57a, 10 of the 11 fail, each on its exploit, the
  F69 and F139 link and FIFO test among them. The one that passes there is the no-home test, which guards
  the follow-up and is not a finding's test.
- Full suite on the two Linux exports: 532 tests, 527 pass, 0 fail, 5 skipped on 458aabf; 521 tests, 516
  pass, 0 fail, 5 skipped on 2a6a57a. The 5 skipped are the Windows-only tests that `hooks/README.md` lists,
  and no test fails on one export only. On the 458aabf export, selfcheck, hooks-readme-check and
  `emit-agents --check` pass. macOS did not run.
- This supersedes the Verification line that says the suite and gates "are quoted in the commit report".
  On Windows 11 with Node 24.22.1 at 458aabf, the full suite ran 532 tests: 532 pass, 0 fail, 0 skipped.
  selfcheck, eidolon-audit, hooks-readme-check, persona-lint and `emit-agents --check` each printed PASS.
