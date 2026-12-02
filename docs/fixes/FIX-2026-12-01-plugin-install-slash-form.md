# FIX: the docs showed a terminal-only install flag as a slash command

Date: 2026-12-01. Found while checking the site's quickstart before release. Fixed the same day in
this repository (`README.md`), in Hearth and in eidolon-setup.

## Symptom

The quickstart told a beginner to type `/plugin install eidolon --marketplace eidolonofficial/Hearth`
inside Claude Code. No source said that the slash command takes `--marketplace`.

## Cause

The platform notes recorded the one-step form for the terminal command:
`claude plugin install <plugin> --marketplace owner/repo`, added in Claude Code 2.1.292 per its
documentation, and listed by `claude plugin install --help` on build 2.1.330. When the plugin route
was written up, the terminal form was copied into a slash command. Hearth's README also gave the
wrong version, 2.1.275.

## Fix

Every place now leads with the documented in-session form, two lines:
`/plugin marketplace add eidolonofficial/Hearth`, then `/plugin install eidolon@hearth`. The
one-line form is given second, as a terminal command, with its version.

## What would catch it earlier

A command shown to a reader is either run once on a real build or cited to the page that documents
that exact form, inside a session or in a terminal, and the note says which.
