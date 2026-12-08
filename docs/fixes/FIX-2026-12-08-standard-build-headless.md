# FIX: a standard build cannot finish where the pipeline expects under claude -p on Claude Code 2.1.335

Date: 2026-12-08

## Symptom

The first run of `node scripts/live-e2e.mjs --tier standard`, from a checkout of the tag `v0.3.0` (Claude Code
2.1.335, claude-opus-5-5), ended FAILED after 23 turns and $0.98. The run wrote its spec. Every Write under
`.claude/waves/` was refused with "Claude requested permissions to edit ... which is a sensitive file", so the run put
its wave plan and the executor's arguments under `.eidolon/scratch/waves/`. It then called the Workflow tool with
`scriptPath` set to the executor in the project's skill copy, and was refused with "Review dynamic workflow before
running". It stopped there, as `references/build-pipeline.md` tells it to, and left the defect unfixed. The trivial
tier of the same checkout, the same day, was PROVEN.

## Cause

Two behaviors of the host, each seen in a probe of its own (haiku sessions in a fresh repository):

- The harness allows `Workflow(eidolon-pipeline)`. That rule starts a script saved under the name eidolon-pipeline and
  refuses a call by `scriptPath`. A project install has no saved name for `workflows/eidolon-pipeline.js` (the plugin
  has `eidolon:eidolon-pipeline`), so the controller can call it only by path, which only the bare `Workflow` rule
  allows. The harness's own test refuses a bare `Workflow` as unscoped, so its scoped rule could never match.
- A Write under `.claude/` in the project is refused in `-p` under `Write`, `Edit`, `Edit(.claude/waves/**)`,
  `Edit(/.claude/waves/**)` and with `--permission-mode acceptEdits`, while a Write elsewhere in the project runs. The
  build keeps its wave plan, its findings table and its packet in `.claude/waves/`. The Wave 5 measurement saw the
  same refusal for setup's `.claude/` files (`docs/insights/INSIGHT-2026-12-07-doctrine-ablation.md`).

One diagnostic run, not a proof, settled what lies behind the two refusals: the same standard tier with the bare
`Workflow` rule in place of `Workflow(eidolon-pipeline)` and nothing else changed (a wrapper around `liveE2e` of the
v0.3.0 checkout). It ran the whole pipeline: the spec; the wave plan, again under `.eidolon/scratch/waves/`; the
executor by `scriptPath` (one build step, one gate, four lenses; GREEN, no must-fix finding, no error); the
architect's table (8 rows, 5 unconfirmed); the packet; a first verifier that returned RED with "failed: none" because
its hash and test commands were denied; one fix round with no source change; a second verifier that ran `npm test`,
`git diff --stat` and the packet check and returned PASS; the decision record; and a commit. 24 turns, $4.86. The
judge then failed exactly the three checks that look in `.claude/waves/` (findings table, packet, verdict) and passed
every other. 42 shell calls across the session and its agents were denied, nearly all because a command began with
`cd <folder> &&` or `git -C <folder>`, which the allowlist's prefix rules do not match; the work went on without them.

## Fix

None in the code yet. Each way out changes what a 0.3.0 user sees, so it is the owner's call (decision record
`docs/decisions/2026-12-07-v0.3-small-plugin.md`, section "After the release: the items never run, 2026-12-08").
What changed now: `references/current-platform-contract.md` states both facts under "Headless runs".

## Verification

The kept run folders and streams of both standard runs and the three probe streams were read end to end, and the
diagnostic's own decision record, findings table and verdicts were read in its project. Nothing was fixed, so there is
no green run to quote.

## What would catch it earlier

Run the standard proof once before a release that changes where the build writes or how it starts the executor. A
test with a fake command line never meets the host's permission checks.
