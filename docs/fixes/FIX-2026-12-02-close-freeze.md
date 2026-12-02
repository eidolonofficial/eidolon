# FIX: a brace group in a git argument hid a hook-skip or a forced push, and a PowerShell environment write went unjudged

Date: 2026-12-02

## Symptom

The automated review of the commit-quality closure (`507824b`) raised two findings, both confirmed through `guard-bash.mjs`
on the merged tree `213f490`:

- `git commit {--no-verify,-m} x` and `git push {--force,origin} main` passed with no verdict. bash expands an unquoted brace
  group before git reads its words, so these run `git commit --no-verify -m x` and `git push --force origin main`.
- In PowerShell, `$env:GIT_DIR ??= "C:/x"; git status` and a `SetEnvironmentVariable` call whose name is a variable passed
  with no verdict from the commit-quality guard, since its setter list names only the usual spellings.

## Cause

The guard reads the words the shell parser gives it, and the parser keeps a brace group as one word, so `{--no-verify,-m}` was
neither a flag nor a value the checks read. Item 4 of the closure had added a brace check for the subcommand word only. The
PowerShell setter list is a list of spellings: an assignment operator other than `=` and `+=`, another item cmdlet on `env:`
or a computed name was not on it.

## Fix

`hooks/commit-quality-guard.mjs`:

- Outside PowerShell, a command that holds `{` is judged a second time as bash expands it, with `braceReadings` from
  `hooks/persona-conduct-guard.mjs` (the reading the seat net and the lane already use). A block on that reading blocks, an ask
  asks, and a group the reader cannot expand asks. A group bash does not expand (inside quotes, or in the dropped commit
  message) gives the same reading, so it changes nothing.
- In PowerShell, a command that runs git and writes a git or home variable in a way the setter list does not name
  (`$env:NAME` with any assignment operator, an item cmdlet on an `env:` path, `SetEnvironmentVariable`), or writes a name it
  computes (a variable, a wildcard, a relative item after `Set-Location env:`, a name that is no string literal), asks. A
  write to an ordinary variable such as `NODE_ENV` stays silent, as the earlier tests pin it. The setter list keeps its block
  for the names it knows.

One existing test changed: `item 4` in `hooks/scan-close-commit-quality.test.mjs` asserted that `git {push,--force,origin,main}`
only asks; judged as bash expands it, that command is a force push and now blocks, so the test expects the block.

Addendum, the same day: the review of `694b5df` found the narrowed rule above incomplete. A name list of git and home
variables leaves out others git and its programs read (`PATH`, `PROGRAMDATA`, `EDITOR`, `PAGER`, `SSH_ASKPASS`), a Copy-Item,
Move-Item or Rename-Item on `env:` can name its target in ways the reader does not follow, and a `SetEnvironmentVariable`
literal may be only part of its first argument. The rule now fails closed: any environment write in a PowerShell command
that runs git asks unless it plainly names one of a few variables known to be harmless (`NODE_ENV`, `CI`, `DEBUG`, `NO_COLOR`,
`FORCE_COLOR`, `TERM`, `TZ`, `LANG`, `LC_ALL`); Copy-Item, Move-Item and Rename-Item on `env:`, a relative item after
`Set-Location env:` and a `SetEnvironmentVariable` whose first argument is not one plain quoted word followed by a comma
always ask. A second existing test changed: `item 7` in `hooks/scan-close-commit-quality.test.mjs` pinned
`$env:HOMEBREW_PREFIX = 'x'; git status` as silent; it now asks (still no block, since HOMEBREW_PREFIX is not a home
variable). `hooks/scan-close-freeze.test.mjs` asserts the new asks and the silent known-harmless names.

Second addendum, the same day: the review of `de6e12e` found the Environment provider's other names
(`Microsoft.PowerShell.Core\Environment::NAME`, a drive `New-PSDrive` maps to it) and `Start-Process -Environment`. Any
mention of `Environment` or `New-PSDrive` in a PowerShell command that runs git now asks, past the two plain
`[Environment]::GetEnvironmentVariable` and `SetEnvironmentVariable` calls read above. This closes the PowerShell
environment class for the commit-quality guard; under the freeze, a later spelling goes to "Known gaps" in
`hooks/README.md`.

## Verification

- `hooks/scan-close-freeze.test.mjs`, 3 tests: on `213f490` (a frozen copy) 0 pass, 3 fail; after the fix 3 pass, 0 fail.
  They cover the expanded hook-skip (`{--no-verify,-m}`, `-{n,m}`), the expanded force (`{--force,origin}`, `{+main,x}`), a
  quoted group and a group in the message that stay silent, a group joined to a substitution that asks, and four PowerShell
  environment writes that ask while a read and a write with no git stay silent.

## What would catch it earlier

A check that reads words should be tested with every form the shell rewrites before the program sees it: quoting, brace
expansion, globbing and variable expansion. The pack is frozen at 0.2.0 (`docs/decisions/2026-12-02-guard-pack-frozen.md`),
so later spellings of this kind go to the known gaps in `hooks/README.md`.
