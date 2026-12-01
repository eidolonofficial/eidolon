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
budget:         <the default turns or tokens for one worker, such as 40 turns; an item may set its own>
gate:           <the project's check commands in order, from its CLAUDE.md; with none there, the done-checks>
lenses:         # one "key: persona" pair per lens; the standard tier runs these four (references/build-pipeline.md, section "Tiers and human stops")
                # model and effort come from each persona's agent file; write them after the persona only to lower them, as in "code-review: qa-test-lead (opus, medium)"
  security:     security-red
  defense:      security-blue
  trust-safety: trust-safety-architect
  code-review:  qa-test-lead
                # trivial: the code-review lens alone, and trivial work needs no wave plan
                # high_risk: security-red runs once per attack surface the plan names, so give each surface a line
                # of its own (such as security-login: security-red), and add a line for any hired expert
verify:         <in-session; or cross-session, which sends VERIFY to a separate session at high_risk only (references/cross-session.md)>

# why: one work item per agent; a write root is shared with no item that runs beside it
items:
  - id:         <a short name, unique in this plan; a brief names its item by it>
    goal:       <the outcome this item makes true, in one sentence; it is the Goal line of the item's brief>
    write_root: <the files or folders this item may change; name files when items share a folder>
    exclusions: <what this item must not touch or do; the Do not touch line of its brief repeats it, with the plan's exclusions and the other items' write roots>
    depends_on: <the ids this item waits for, or none>
    persona:    <a roster persona, or a hired expert>
    model:      <an alias, from the persona's agent file>
    effort:     <from the persona's agent file>
    budget:     <optional: the turns or tokens for this item; with none, the plan's budget line applies>
    done_check: <the command or observation that proves this item, and the result that counts>
  - id:         limiter                      # one filled item, as an example; delete it
    goal:       a client over the limit gets a 429 with a Retry-After header
    write_root: src/limit/
    exclusions: the auth middleware
    depends_on: none
    persona:    backend-data-engineer
    model:      sonnet
    effort:     high
    budget:     40 turns
    done_check: npm test -- limit exits 0

# why: the person sees the size and the stops before anything is launched. S is the number of items and
#      L the number of lenses. The architect is tech-lead-architect and the verifier is verifier, each at
#      its agent file's model and effort; the verifier is one run in-session or cross-session. Every
#      other run, such as a fire drill (high_risk only) or a research leg, adds a term to the count
count:          <S steps + 1 gate + L lenses + 1 architect + 1 verifier = T agent runs, and at most 2 x 3 = 6 more in the fix loop>
stops:          <the human stops this build will make: its tier stops, and any consent moment inside the run>
                # standard: spec approval; one final review before the commit of record
                # high_risk: spec approval; plan approval (this plan with its agent count, and any expert hire); the final review
                # trivial: none, and no wave plan is written
```
