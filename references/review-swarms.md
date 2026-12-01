# The staffed swarms (engineering, code review, trust and safety, ship and upload)

The four staffed swarms of the build pipeline (references/build-pipeline.md): the one that builds, the
two that review beside the security swarm (references/security-swarm.md), and the one that deploys. A
swarm is the set of agents that share one role in one stage; each agent is seated with a roster
persona and starts from a brief (references/conductor-standard.md, section "3. Personas and briefs").
Terms are in references/glossary.md.

## What every swarm owes

```yaml
# why: said once here, so no swarm section repeats it
evidence:     literal: file and line, command and output, or the failing element; never "I checked"
two_signals:  a finding, and a claim of clean, rests on two independent signals; one reading is a claim
manifest:     every report opens with its coverage manifest: what was checked, what each check found,
              what was confirmed clean, and what was not run and why; the absence of a finding is
              never read as clean
findings:     go to the architect's one table (references/architect-synthesis.md, section "The
              disposition table"); no swarm takes a finding to the person itself
out_of_scope: a finding beyond self-assessment (a formal privacy assessment, an assistive-technology
              audit) is escalated to independent review, never faked
five_parts:   each swarm below names its failure, its evidence, its manifest, its fire drill (run at
              high_risk only) and what blocks closeout
loadout:      each persona's own file lists the skills it uses
```

## The lens verdict

```yaml
# why: a lens that reports prose can be read as clean; a score, a pass or fail, and evidence cannot
lenses:    security (references/security-swarm.md), trust and safety, and code review; the ship swarm
           returns the same verdict at SHIP
verdict:
  score:    0 to 1, the share of the lens's coverage manifest checked with evidence
  result:   pass | fail
  evidence: per finding and per claim of clean
rule:      a lens fails on any blocker in its "What blocks closeout" list, whatever its score; the
           score measures coverage, never a pass threshold
executor:  a lens changes nothing on either path (the host enforces that only for an agent file with no
           Edit or Write tool; references/build-pipeline.md, "Dispatch assembly", read_only); each
           blocker is a must-fix finding, which the fix loop
           takes; verdict carries the result, the score and what was not run, as in "fail 0.8; not
           run: the dynamic scan" (references/build-pipeline.md, section "Executor")
fire_drills:   # high_risk only: a planted defect the lens must catch before its real pass
  security:     a planted vulnerability caught at the right file and line
  trust_safety: a seeded line that logs personal data and an unlabeled input, both caught
  code_review:  a planted behavior change trips a suite failure; an all-pass is a coverage gap to report
  ship_upload:  a seeded missing env var or staged secret blocks the ship gate
drill_run:     by direct dispatch in a throwaway worktree before the review, never in the tree the
               lenses read; each drill is in the wave plan's count; it proves that the lens catches
               its planted defect in this codebase, on the tree as it was before the change
```

- At high_risk, run each lens's fire drill before its real pass. A lens that misses its drill is not trusted: fix its brief and drill again, or report it as not run.
- At trivial and standard, run no fire drill.
- Return the verdict first, ahead of the findings.
- Treat a lens with no manifest or no evidence as fail, never as clean.

## Engineering swarm

Builds against the spec at BUILD. The wave plan names one persona per work item: fullstack-engineer,
backend-data-engineer, frontend-engineer, ux-interaction-designer, information-architect or
devx-engineer (references/personas/), or a hired expert.

```yaml
# why: a build that proves each item as it goes hands the reviewers evidence instead of a claim
unit:          one work item per agent; independent items run in parallel, and only a true dependency
               runs in order
test_first:    the item's test is written first and must fail before the change, then pass after; a
               test that passes before the change guards nothing, so fix the test before building;
               where a failing check already reports the bug, that check is the red
against_spec:  the change is measured against the spec's acceptance criteria, not a guess
no_drift:      a new idea is noted for a later work item, never added to the live diff
simpler:       on non-trivial work, stop once and ask whether a smaller, simpler change would do
named_failure: a stub instead of a fix; "works" with no test; the test-first step skipped
manifest:      per item: what was built, what its test checks, and what was left out of scope and why
never_final:   the swarm never reviews its own work as the last signal; the lenses and VERIFY do that
```

```yaml
# why: what an item hands forward, and the claims that are refused
required: [the test name and the behavior it checks, the test output red before the change, the test
           output green after, the spec acceptance line the change satisfies, the diff that made it pass]
rejected: ["I implemented it", "it works", "looks done", a green with no red before it]
executor: each step reports summary, files_changed, tests_written, red_then_green, evidence, not_done and
          central_claim, all required (references/templates/brief.md)
```

### What blocks closeout

```yaml
# why: an item that hits any of these is reopened, not counted; the controller checks each by state
stub_or_todo:  a stub, a TODO or a NotImplementedError in the item's deliverable
no_red_first:  a passing test with no evidence that it failed before the change
suite_red:     the build or the full suite left red
spec_mismatch: the change does not meet the spec acceptance line it claimed
scope_drift:   changes outside the item's write root landed in the diff
```

## Code review swarm

Finds redundancy and unguarded behavior at REVIEW; at trivial it is the only lens, and runs when
behavior changed. Seated as qa-test-lead (references/personas/qa-test-lead.md), which has no Edit or Write.

```yaml
# why: a cleanup is safe only when the suite proves that nothing it runs has changed
read_only:          the lens changes nothing and applies nothing; it returns each simplification, each
                    duplicate to remove and each missing test as a proposed patch with the file and the
                    exact lines, and a builder applies it (a fix round, or a later work item)
guards_behavior:    the tests that passed before the change still exist and still pass: none deleted,
                    skipped or weakened to go green
behavior_change:    a change in behavior that the spec does not ask for is a finding for a builder,
                    never a silent edit
simplify_and_dedup: duplication, dead code, a tangled path or a needless abstraction is a finding with
                    the proposed patch; the lens runs the suite with the patch applied in a scratch copy
                    that is discarded, and the passing set must stay identical
guarding_proof:     a refactor is safe only where the suite guards the behavior; where it does not,
                    the gap is a finding before any cleanup
named_failure:      a behavior-changing edit disguised as a cleanup
manifest:           what could be simplified, what was left alone and why, and which parts have no
                    behavior-guarding test
```

```yaml
# why: what the lens hands forward, and the claims that are refused
required: [the suite result before the change and, with the proposed patches applied in a scratch copy, after
           them (the two passing sets), each proposed simplification or missing test as a patch, for a
           behavior change the file and line and the test that shows it]
rejected: ["cleaned it up", "simpler now", a green after with no identical green before, a refactor in
           a region with no behavior-guarding test]
```

### What blocks closeout

```yaml
# why: each line is a way a change in behavior slips through as a cleanup
suite_not_identical:    the passing set differs before and after (a test removed, skipped or weakened)
silent_behavior_change: a change in behavior that is applied as a cleanup and not reported as a finding
unsafe_refactor:        a refactor in a region with no guarding test, with no coverage gap reported first
```

## Trust and safety swarm

Checks who is harmed, excluded or exposed, at REVIEW from the standard tier up. Seated as
trust-safety-architect (references/personas/trust-safety-architect.md).

```yaml
# why: the person on the steepest gradient is the design floor; accessibility added later costs far
#      more than accessibility designed in
privacy:        GDPR and CCPA: lawful basis, data minimization, purpose limitation, the right to
                erasure; personal data at rest and in motion, in logs and in errors
accessibility:  WCAG 2.2 Level AA: the keyboard path, focus, contrast, status messages, target size
harm_and_abuse: who can be hurt, who can weaponize the feature, what the most vulnerable user meets first
fairness:       a recognized AI-risk or fairness frame (for example NIST AI RMF) when the change ranks,
                scores, filters or decides about people
named_failure:  survivorship bias: "no issues" with no coverage stated
manifest:       the categories run, what each found, what was confirmed clean, and what was not run and why
```

```yaml
# why: the evidence each category must carry, and the claims that are refused
privacy:        the field and its file and line; whether it is logged, stored or sent; the lawful
                basis or the absence of one
accessibility:  the exact WCAG criterion (number and name), the failing element, and the keyboard or
                assistive-technology path that breaks
harm_abuse:     the concrete actor and the concrete harm; who is excluded and what they meet first;
                never "this could be misused"
fairness:       the input that drives the decision, the group it disadvantages, and the measured or
                reasoned disparity
rejected:       ["no privacy issues", "looks accessible", "seems fair", a claim of clean with no coverage section]
```

### What blocks closeout

```yaml
# why: each line is a way harm reaches a person while the report reads clean
no_manifest:        the coverage manifest is missing or does not state what was not run
high_harm_or_pii:   a high-severity harm finding, or a leak of personal data, with no remediation
a11y_signoff_alone: conformance signed off from a linter alone, with no element-level evidence or
                    keyboard walk-through, on a change that needs an audit
```

- Put who is harmed and the legal exposure on every high-severity harm or personal-data finding.

## Ship and upload swarm

Runs SHIP, only when the change deploys: after the final review and before CLOSE. Seated as
devops-release-engineer, with documentation-architect for the changelog and the runbook
(references/personas/devops-release-engineer.md, references/personas/documentation-architect.md).

```yaml
# why: a deploy is the step a commit cannot take back, so readiness is shown item by item and the person says go
consent:       the deploy is a consent moment at any tier: the person approves it after the checklist
               is green; a screenshot or a health check proves the deploy happened, not that it is right
deploys_on:    only a brief that states the person's sign-off for this release; without one the swarm
               returns the readiness evidence and the go or no-go question, and runs no deploy, however
               green the checklist (references/personas/devops-release-engineer.md)
interview:     before the checklist, ask only what the spec and recon leave open, one question at a
               time (references/interview.md): where it deploys, who it affects, what the rollback
               is, what must be in place first, and what deployed and healthy looks like in a way
               that can be checked; the answers go into the decision-log entry
never:         ship on a red gate; ship with no tested rollback
named_failure: "ready" with no checklist; shipping on a red gate
manifest:      every checklist item with its signal, anything deferred and why, and the state of
               every upstream manifest
```

```yaml
# why: each readiness item carries its own literal signal; "it is ready" is not one
build:           the release build is green; the artifact exists and is the one tested
env_and_secrets: every required env var is present; no secret is staged into the artifact or the
                 repository (a secret scan is clean)
migrations:      any migration has run or is staged, with its rollback stated and tested
rollback:        the revert path is tested, not assumed; the previous version can be restored
upstream:        every upstream manifest is clean (engineering, security, trust and safety, code
                 review, the disposition table); the chain is only as shippable as its weakest
                 verified link
health:          the post-deploy health check, and what a healthy state looks like
docs:            the changelog entry, the runbook, and the clean-clone onboarding path
rejected:        ["it is ready to ship", "deploy looks good", a green checklist with no signal per item]
```

### What blocks closeout

```yaml
# why: each line is a deploy that cannot be defended afterwards
red_gate:        any readiness item not green with evidence
dirty_upstream:  any upstream manifest not clean
no_rollback:     a deploy with no tested revert path
staged_secret:   a secret staged into the artifact or the repository
missing_env:     a required env var absent at deploy time
no_user_signoff: a deploy the person has not approved
```
