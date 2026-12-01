# FIX: the update check compared two different version streams

Date: 2026-12-01. Found in the 0.2 audit of the four repositories; fixed the same day.

## Symptom

`scripts/check-updates.mjs` could tell a person that Eidolon was up to date when a newer Eidolon
had shipped, and could keep offering an update that did not exist. Two examples from the release
history: a Hearth v0.1.1 install carries Eidolon 0.1.2 and was told "up to date" although Eidolon
0.1.3 had shipped; and a future Hearth v0.1.3 that bundles Eidolon 0.1.4 would tell an Eidolon
0.1.3 user "up to date (v0.1.3)".

## Cause

The check read the installed Eidolon version (the first `## vX.Y.Z` heading of `CHANGELOG.md`) and
compared it with the tag of the latest Hearth release. Eidolon and Hearth number their releases
separately: Hearth v0.1.2 bundles Eidolon 0.1.3. The comparison only looked right while the two
numbers happened to be close.

## Fix

The check now compares like with like. It finds the latest Hearth release, reads the Eidolon version
that release bundles (the first `## vX.Y.Z` heading of `skills/eidolon/CHANGELOG.md` at that tag),
and compares it with the installed Eidolon version. The Hearth doors still call the same function
with their own Hearth version and no `bundled` flag, which keeps their comparison Hearth to Hearth.
When the check is switched off it makes no request and asks nothing; on any network error it stays
quiet and claims no update.

## Verification

- `scripts/check-updates.test.mjs`, with a fake fetch: Hearth v0.1.3 bundling Eidolon v0.1.4 against
  an installed v0.1.3 reports an update; Hearth v0.1.2 bundling Eidolon v0.1.3 against an installed
  v0.1.3 reports none; a failed second request reports none.
- One run against the real GitHub API on 2026-12-01 printed `Eidolon is up to date (v0.1.3).` and
  cached `{tag: v0.1.2, version: 0.1.2, eidolon: 0.1.3}`.

Not verified: a run against a Hearth release that bundles a newer Eidolon, because none exists yet.
