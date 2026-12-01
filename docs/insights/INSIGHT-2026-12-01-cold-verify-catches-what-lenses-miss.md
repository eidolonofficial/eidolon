---
date: 2026-12-01
status: active
evidence: a scratch fixture build (base bf7d841), executor run wf_a7462272-5f3, the findings table, packet and packet-2 verdicts
applies_to: references/build-pipeline.md (VERIFY), references/cross-session.md, references/personas/verifier.md
---

# A cold verifier from a packet catches what parallel lenses miss

## What worked

The first real run of `workflows/eidolon-pipeline.js` built a small `truncate` helper in a scratch
fixture: two build chains, the gate, four review lenses and one fix round, ten agents in all. It
returned GREEN. The architect then turned every finding into a 12-row disposition table.

A fresh verifier was given only the packet that `scripts/verify-packet.mjs` assembles (the diff, the
spec, the rubric and a manifest) and returned RED on two items that four lenses and the fix checker
had all passed. `space > 0` meant a space at index 0 was never a cut point, which the spec's AC4
allowed in so many words. A `RangeError` guard was in the code although the spec did not ask for it.
Both were real defects against the spec as written, and both were found because the verifier judged
the diff against the spec line by line instead of judging the code on its own terms.

## Why it generalizes

The lenses each read the change through one concern (attack, defense, harm, test coverage) and the
conversation that built it. The verifier reads nothing but the packet, so it cannot share the
build's reading of the spec. The same split helps anywhere a team reviews its own work: a release
checklist read by someone who did not write the release, a migration plan checked against the data
by someone who did not write the plan, a security fix proved on a second signal by a second agent
(references/security-swarm.md, "How red and blue close a finding").

## What it is not

It is not a reason to drop the lenses. The lenses found the surrogate-pair cut and the missing tests
that the verifier's rubric does not ask about. It is not proof that the verifier is always right
either: on the second try its RED rested on a fix the controller had made without amending the spec
(docs/fixes/FIX-2026-12-01-fix-now-row-added-behavior.md). A RED is a finding to read, not a verdict
to obey blindly.
