> How to use: at PLAN, before the first fan-out, copy this file to `.claude/waves/DATE-SLUG.md` and replace every prompt in angle brackets (`references/conductor-standard.md`, section "2. Dispatch and the wave plan"). Trivial work needs no wave plan.
> Then delete these two lines and the example item. A plan that still matches the tree is reused when a session resumes, and at high_risk the person approves it before any agent starts. Terms are in `references/glossary.md`.

# Wave plan: WORK ITEM

```yaml
# why: every prompt is assembled from these lines (references/build-pipeline.md, section "Dispatch assembly")
spec:           docs/spec/DATE-SLUG.md
pre_run_commit: <the commit hash before any change, from git rev-parse HEAD; it is the rollback point>
tier:           <standard or high_risk, as the spec states it>
outcome:        <the signal the work exists for, copied from the spec's outcome_signal>
inventory:      <what a read-only look found: the files, data and running state the work touches>
exclusions:     <what no item may touch or do, from the spec's must_never and boundaries.never; every brief repeats it>
gate:           <the project's check commands in order, from its CLAUDE.md; with none there, the done-checks>
lenses:         # one "key: persona" pair per lens; these four are the lenses of the standard tier
  security:     security-red
  defense:      security-blue
  trust-safety: trust-safety-architect
  code-review:  qa-test-lead
                # at high_risk, security-red runs once per attack surface: give each surface a line of its own
                # (such as security-login: security-red), and add a line for any hired expert
verify:         <in-session; or cross-session, at high_risk only (references/cross-session.md)>

# why: one work item per agent; a write root is shared with no item that runs beside it
items:
  - id:         <a short name, unique in this plan; a brief names its item by it>
    goal:       <the outcome this item makes true, in one sentence; it is the Goal line of the item's brief>
    write_root: <the files or folders this item may change>
    depends_on: <the ids this item waits for, or none>
    persona:    <a roster persona, or a hired expert>
    model:      <an alias, from the persona's agent file>
    effort:     <from the persona's agent file>
    done_check: <the command or observation that proves this item, and the result that counts>
  - id:         limiter                      # one filled item, as an example; delete it
    goal:       a client over the limit gets a 429 with a Retry-After header
    write_root: src/limit/
    depends_on: none
    persona:    backend-data-engineer
    model:      sonnet
    effort:     high
    done_check: npm test -- limit exits 0

# why: the person sees the size and the stops before anything is launched. S is the number of items and
#      L the number of lenses. The verifier is one run in-session or cross-session. Every other run,
#      such as a fire drill or a research leg, adds a term to the count
count:          <S steps + 1 gate + L lenses + 1 architect + 1 verifier = T agent runs, and at most 2 x 3 = 6 more in the fix loop>
stops:          <the human stops this build will make: its tier stops, and any consent moment inside the run>
                # tier stops at standard: spec approval, the final review
                # tier stops at high_risk: spec approval, plan approval, the final review
```
