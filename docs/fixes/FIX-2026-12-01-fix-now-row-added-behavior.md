# FIX: a fix-now row added behavior the spec did not state, and VERIFY failed it

Date: 2026-12-01. Observed in a scratch fixture build of a `truncate` helper (base `bf7d841`), the
first end-to-end run of the executor. Fixed in the documents the same day, in
`references/architect-synthesis.md`, section "The disposition table".

## Symptom

The disposition table marked F-02 (a cut could split a surrogate pair) as fix-now, and the
controller had it fixed in fix round 2 with a helper that never ends a cut on a high surrogate. The
second cold verify returned RED: for a `max` under 3 the spec's AC4 asked for exactly the first
`max` characters, and the surrogate-safe cut could return fewer. That was the third red of the
build, so by the bounded fix loop the build stopped and the question went to the person.

## Cause

The fix was right about Unicode and wrong about the contract. A fix-now row that adds behavior (a
new guard, a new error, a new limit) changes what the change does, so it changes the spec. The
controller applied it without amending the spec, and the verifier, which judges the diff against
the spec as written, failed it as it should. The table's rules had no line for this case.

## Fix

`references/architect-synthesis.md` now says that a fix-now row that adds behavior the spec does
not state is a spec change: it goes back for spec approval first, or the cold verifier will rightly
fail the change against the spec as written.

## What would catch it earlier

When a finding's proposed fix adds a line of behavior, the table should show the spec line it
amends next to the fix, so the person approves both at once.
