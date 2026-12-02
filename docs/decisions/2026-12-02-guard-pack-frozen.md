# 2026-12-02: the example guard pack is frozen at 0.2.0

Status: accepted (owner decision of 2026-12-02, recorded in the journal `~/.claude/plans/journal-eidolon-v0.2.md`).

Supersedes in part: `2026-12-01-v0.2-hooks-as-examples-and-swarm-executor.md`, only where it reads as if the guard pack is
maintained and hardened release by release. Its rule that the pack is an opt-in example, never wired by default, holds.
Nothing in an earlier record is edited; this record is the newer word.

## Context

- The pack judges each shell command from its text: `hooks/shell-operation.mjs` reads bash and PowerShell the way those
  shells read them, so the other guards can tell where a command writes. Eight rounds of automated review of the 0.2 branch,
  then a Claude Security scan of the whole repository on 2026-12-01, kept finding spellings that slipped past it. The scan
  found 95 issues, 54 of them in that one file. All 95 are fixed with a test each (`docs/fixes/FIX-2026-12-01-scan-*.md`),
  and a closing pass closed 38 of the 41 follow-ups that the review of those fixes raised, two more in part, and left one
  open (`docs/fixes/FIX-2026-12-02-close-*.md`).
  Each pass still found more: a probe on 2026-12-02 found about twenty further spellings that pass silently, listed in
  `hooks/README.md` under "Known gaps".
- The cost is paid on every tool call: one Node process per matched call, 100 to 260 ms each, and a command with some
  25,000 operands runs past the 20 second hook timeout.
- Claude Code has the primitives that do this job without reading command text: its sandbox mode (or a container) for
  isolation, permission deny rules, and git as the undo. For a project's own few rules there is hookify, a copy of
  `hooks/starter-guard.mjs`, or a permission rule (`references/hook-generation.md`).

## Decision

1. The guard pack in `hooks/` is frozen at 0.2.0: no new checks and no further hardening rounds. A spelling found to slip
   past a check is added to "Known gaps" in `hooks/README.md`, not fixed.
2. A defect that breaks ordinary work in a project that wired the pack (a crash, a false block of a plain command) may
   still be fixed.
3. The pack keeps working for a person who wires it: `--guards` and `--unwire` stay, and it stays opt-in.
4. Eidolon points people to Claude Code's sandbox mode or a container, permission deny rules and git for isolation, and to
   `references/hook-generation.md` for a project's own rules.
5. Planned for 0.3, not done here: Eidolon as a small plugin (the setup skill, the build pipeline as a recipe on the
   Workflow tool, the agent roster, and hookify or the starter guard for a project's rules), the shell parser retired, and
   the doctrine cut to what measurably changes how Claude works.

## Consequences

- `hooks/README.md`, the README, SKILL.md, the setup and hook-generation references, the glossary, the platform contract
  and the changelog call the pack a frozen example and name the alternatives.
- The open gaps found on 2026-12-02 ship with 0.2.0 as listed gaps. A person who wires the pack does so knowing them.
- Two findings of the last review were fixed before the freeze because the fix was small and the gap hit the pack's
  first promise (a hook-skipping commit and a forced push spelled with a brace group):
  `docs/fixes/FIX-2026-12-02-close-freeze.md`.
