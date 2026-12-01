# FIX: verify-packet wrote a packet for --help, and for a missing spec

Date: 2026-12-01. Found while assembling the verify packet of a scratch fixture build. Fixed the same
day in `scripts/verify-packet.mjs`, with two new tests in `scripts/verify-packet.test.mjs`.

## Symptom

`node scripts/verify-packet.mjs --help`, run from a project to read the usage, printed "PASS  verify
packet assembled at verify-packet" and wrote a `verify-packet/` folder into the project. An untracked
folder like that also lands in the next packet's diff. A missing `--spec`, or a mistyped spec path,
gave a packet whose `spec.md` said "(no spec provided)", and a mistyped `--rubric` path fell back to
the default rubric, both without a word.

## Cause

The command line was read by looking up each known flag; anything else was ignored, and every value
had a default. A packet with no spec cannot be judged, yet nothing refused it.

## Fix

`--help` and `-h` print the usage and write nothing. Any other option outside `--base`, `--spec`,
`--rubric`, `--out` and `--check` is refused, and so is an option with no value. `--spec` must name
an existing file and `--rubric`, when given, must too; otherwise the script fails before it writes
anything. `scripts/live-e2e.test.mjs` built its "standard without a spec" state by never writing the
spec, which the packet now refuses; it now writes the spec, assembles the packet and then removes the
spec, so the state check still names exactly the missing spec.

## What would catch it earlier

Every script that writes files gets a test that runs it with `--help` and with an unknown option and
asserts that nothing was written.
