# FIX: hooks and scripts started programs by bare name, which on Windows runs a copy in the project folder

Date: 2026-12-01. Found by a Claude Security scan of the 0.2 branch at 9f44eda (findings F41, F43, F56, F61
and F66, all MEDIUM), and widened by a search for the same shape. Fixed the same day with a shared module,
`hooks/trusted-exe.mjs`, test first: `hooks/trusted-exe.test.mjs`.

## Symptom

On Windows, Node's spawn of a bare program name looks in the child's working folder before PATH. Hooks
and scripts started `git`, `tar` and `mempalace` by bare name, often with the project folder as the working
folder: the commit-quality, visual-evidence, session-save, graphify and mempalace hooks, the shell parser's
archive listing (`tar` in the archive's folder), the installer, the git-hooks inspector, `verify-packet`
and `live-e2e`. A cloned repository that ships `git.exe` or `tar.exe` in its root would have it run with the
user's rights, outside every guard, at the next commit check, compaction or install preview. `selfcheck`
started `node` the same way. The codebase-memory hook also ran the program that the project's own
`.claude/codebase-memory.json` names, so a repository could point it at a program it ships.

## Cause

No call site resolved the program it started, and nothing in the suite said that a program found in the
working folder is not trusted.

## Fix

`trustedExe(name)` returns the absolute path of the first match on PATH, reading absolute PATH entries only
(an entry of `.`, an empty entry or a relative one names the working folder), and on Windows only `.exe`
and `.com` files, which are all that a spawn without a shell can start. With no match it returns the bare
name, so the spawn fails as it did before and never runs a program from the working folder. Every
production call site goes through it, and `selfcheck` starts `process.execPath`. `outsideProgram`, for the
codebase-memory hook, looks a bare name up on PATH, refuses a relative path, and refuses an absolute path
inside the project in any spelling (a junction, a symlink, an 8.3 name, another letter case).

## Verification

- `hooks/trusted-exe.test.mjs`: 5 tests, 5 pass, 0 skipped on Windows; each test runs its own system's
  rules, so none is skipped on Linux or macOS either. One test scans every production file in `hooks/`,
  `scripts/` and `workflows/` and fails on a spawn of a literal program name; at 9f44eda it lists 15 such
  calls in 9 files, and none after.
- On this machine, `trustedExe('git')`, `'tar'` and `'node'` resolve to the Git for Windows and Node.js
  installs under `C:\Program Files`.

## What would catch it earlier

The source scan in `hooks/trusted-exe.test.mjs` now does: a new spawn of a literal program name fails the
suite.

## Addendum: a program not on PATH, and the configured program

Added on 2026-12-01, after an automated security review of commit 861da5c. Two gaps in the fix above:

- With no match on PATH, `trustedExe` returned the bare name, and a spawn of a bare name looks in the
  working folder again, which put the planted program back in reach. It now returns null; `spawnTrusted`
  and `execFileTrusted` turn null into the failure a missing program gives (`ENOENT`), and nothing runs.
  A UNC PATH entry is not read either.
- `outsideProgram` took any absolute path outside the project, including a UNC share
  (`\\server\share\x.exe`), so a repository's `.claude/codebase-memory.json` could still choose a
  remote program. `configuredProgram` replaces it: the configured path counts only when its file name is
  `codebase-memory-mcp`, it is an absolute path on a local disk, a file, and outside the project in every
  spelling; anything else falls back to `codebase-memory-mcp` on PATH. The hook runs it from its own
  folder, not the project.

`hooks/trusted-exe.test.mjs` covers both, red on 861da5c for the null and UNC cases.

## Addendum: the program path leaves the project's file

Added on 2026-12-01, after a third automated security review. Taking `exe` from the project's
`.claude/codebase-memory.json`, even with the checks above, still let a file that a repository can commit
choose which program runs, and the hook showed the model that raw value. The program path now lives in the
user's own `~/.claude/codebase-memory.json` (`userProgram`): an absolute path on a local disk whose real
path, after links, is a file named `codebase-memory-mcp`; the real path that was checked is the one run and
shown. Without a user entry the program is looked up on PATH, and an `exe` in the project's file is ignored.
The project's file now gives only the project name, which must be a plain identifier (letters, digits,
`.`, `_`, `-`) because the model is shown it. `references/setup-workflow.md` says where setup writes each
value. Tests: `hooks/trusted-exe.test.mjs` (userProgram) and `hooks/codebase-memory-orient.test.mjs`
(resolveOrientation).
