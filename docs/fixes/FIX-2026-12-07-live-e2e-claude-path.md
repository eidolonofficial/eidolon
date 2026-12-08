# FIX: live-e2e --claude PATH could not run any program given by its path

Date: 2026-12-07

## Symptom

`node scripts/live-e2e.mjs --claude <full path of claude.exe> --tier trivial`, the form its usage line gives, ended
NOT RUN with "the claude command line is missing or does not run (...claude.exe): ...claude.exe was not found on PATH",
although the file was there and ran. Found on the first run of the proof mode, after the release of 0.3.0. The Wave 5
series never met it: its runner put the folder of the desktop app's command line first on PATH and passed no
`--claude`.

## Cause

The fix of 2026-12-01 (`FIX-2026-12-01-bare-program-spawn.md`) sent every spawn of `live-e2e` through
`spawnTrusted`, which looks a bare name up on PATH and, by design, returns "not found" for any path: a path is left to
its caller to vet. `live-e2e` never vetted one, so `--claude` could only take a bare name. The tests replace the
command line with a fake, so none of them started a real program through it.

## Fix

`scripts/live-e2e.mjs`: `defaultRun` still looks a bare name up on PATH with `spawnTrusted`. A path given with
`--claude` is the person's own choice of program: it runs as given when it is absolute and names a file, and anything
else (a relative path, a folder, a missing file) fails with "is not an absolute path to a file" and runs nothing.

## Verification

- A new test in `scripts/live-e2e.test.mjs` starts the real Node.js by its absolute path through `defaultRun`, and
  checks that a relative path and a folder run nothing and that the run then ends NOT RUN. Red with the body of v0.3.0
  ("node.exe was not found on PATH"), green after the fix.
- The full suite, quoted in the decision record entry of this change.

## What would catch it earlier

Run each command line form that a usage line offers once, for real, before the release that ships it. A test that
replaces the program cannot see how the program is found.
