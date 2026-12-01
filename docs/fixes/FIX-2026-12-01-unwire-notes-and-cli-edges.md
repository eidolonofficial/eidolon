# FIX: --unwire notes that were silent or false, and five command line edges of the installer

Date: 2026-12-01. Found by an independent review of `scripts/install.mjs` on the 0.2 branch. Fixed the
same day in `scripts/install.mjs` and `hooks/policy-manifest.mjs`, test first: the tests whose names
start with "edges" in `scripts/install.test.mjs` and `hooks/policy-manifest.test.mjs`.

## Symptom

1. `--unwire` on an install wired before 0.2 removed every deny rule its policy manifest listed,
   including a rule the person had written that was identical to a pack rule, and said nothing about
   it. Only the diff showed the line going. `--help` said the person's own deny rules stay, with no
   exception.
2. The note on floor rules that stay said they "were in .claude/settings.json before the guard pack
   was wired". After a lost policy manifest and a fresh `--guards`, which is the recovery the MANAGED
   POLICY block tells a person to run, `denyBefore` holds the whole floor that the pack itself wrote
   earlier, so the sentence was false there. The recovery text did not say that wiring again counts
   the rules already present as the person's own.
3. `--unwire` with nothing wired printed "nothing is wired" and exited 0, but the same command with
   `--yes --expect-plan X` printed "Installation plan changed; review a new preview" and exited 1.
4. `--unwire --lock no-such-file` exited 0: the lock was silently ignored.
5. `--project` or `--home` naming a folder that does not exist printed a raw
   `ENOENT: no such file or directory, realpath ...`.
6. A digest that did not match said only that the plan changed, although a mistyped digest is the
   likelier cause.
7. "Invalid work type" named neither the value given nor the valid ones.

## Cause

1. A 0.2 manifest wrote `denyBefore` only when it was non-empty, so a 0.2 manifest and one written by
   0.1 (v0.1.0 to v0.1.3, the same keys) could look identical, and nothing could tell when to warn.
2. The note described the first wiring only.
3. `install()` compared the digest before looking at the plan, and an empty plan has a digest too.
4. `planInstall` set `lock` to undefined for an unwire, and the command line did not refuse the pair.
5. `realpathSync.native` ran on the folder with no check, and a regular file passed it.
6. and 7. The messages were written for the common case only.

## Fix

1. `--guards` now always writes `denyBefore`, empty or not, so an entry without it was written
   before 0.2. Over an install wired before 0.2 an empty list is left out, so a re-wired old install
   stays marked. When such a manifest makes `--unwire` remove at least one deny rule, the preview
   prints a NOTE: the install was wired before 0.2, so the installer cannot tell a rule you wrote from
   an identical pack rule; every listed rule goes and the diff shows each; if `.claude/settings.json`
   existed before that install, its backup under `.eidolon/backups/` holds the settings from before.
   (A first wording promised that backup unconditionally; a second review found that an install which
   created the settings file has none.) The behavior is unchanged
   (the shortcut comment in `unwireItems` says why). `--help` says the same for `--unwire` in one
   clause.
2. The note now says the rules "were already in .claude/settings.json when the guard pack was last
   wired, so they count as yours and stay", which is true on both paths. The MANAGED POLICY recovery
   text adds that wiring again with `--guards` counts the deny rules already in the settings as the
   person's own, so a later `--unwire` leaves them, and that `--unwire` without a policy manifest
   removes the hook handlers and leaves the deny rules alone. The recovery command is unchanged.
3. An unwire whose plan is empty skips the digest comparison: `--yes --expect-plan` with any digest
   prints the nothing-is-wired message, writes nothing and exits 0. `--yes` without `--expect-plan`
   is still refused, as `--help` documents.
4. The command line refuses `--unwire` with `--lock` with the other combinations: "--unwire needs
   --project and cannot be combined with --guards, --home, --replace or --lock; it copies no files,
   so it takes no --lock". Exit 1, nothing written. `--help` lists `--lock` too. The API still ignores
   a lock for an unwire: a first version refused it in `planInstall`, and a second review found that
   Hearth's `prepareHearth` always passes its vendor lock, so Hearth's `--unwire` would have failed
   as soon as it bundled this installer.
5. A missing folder gets "The folder given to --project does not exist: PATH; create it or choose
   another, then retry" (or `--home`), and a regular file in its place gets "The path given to
   --project is not a folder: PATH", both at the preview, before any digest. Exit 1, nothing written.
6. The mismatch message keeps "Installation plan changed; review a new preview" and adds that the
   digest may also have been mistyped.
7. The message is `Invalid work type "VALUE": use standard or infrastructure`.

## What would catch it earlier

Every installer refusal and every note gets a test that runs the real command line and reads the
words, not only the exit code. A note that claims something about history ("before", "earlier") gets
a test on each path that can produce it, the recovery path included.
