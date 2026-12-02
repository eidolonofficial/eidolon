---
date: 2026-12-01
status: active
evidence: the journal entries for commits 00222dd and 27088ed (suites run on scratch copies, 0 fail)
applies_to: CLAUDE.md ("Gates"), any suite that installs or hashes its own checkout
---

# Run a suite that installs its own checkout on a frozen copy

## What worked

Several tests install this checkout into a temporary home and compare what they copied with a lock
of file hashes. While other agents were still saving files in the same tree, those tests failed with
"Installation source changed": the source moved between the hash and the copy. Nothing was wrong
with the installer. Copying the tree to a scratch folder first (`robocopy SRC DST /MIR /XD .git
node_modules`) and running every gate there gave a stable result: 486 tests, 485 pass, 0 fail and
the one named skip, with selfcheck, audit, the hooks README check, the persona lint and the agent
check all passing.

## Why it generalizes

Any check that reads its own source twice is exposed to the same race: a packager that hashes then
zips, a release script that tags then builds, a verify packet assembled while a builder is still
writing. Freezing the input first makes the result a property of one state of the tree, which is
what a reviewer needs to quote.

## What it is not

It is not a way around a real failure. The copy must be made after the last edit that the result
is meant to cover, and a red on the copy is a red. It also says nothing about the live tree after
the copy was made; the commit that follows must contain exactly what was copied, so check
`git status` before committing.
