# Eidolon maintenance guide for Claude Code

This repository is the Eidolon skill. Read the existing code before changing it, keep its working
parts, and change only the requested scope. Loading this file is not an installation request: do not
launch setup or seat a persona because it loaded.

## Read before changing

```yaml
# why: each area has one owning file; reading it first stops a second, drifting copy of a rule
router:         SKILL.md (modes, invariants, "Read next" lists every reference)
decisions:      docs/decisions/2026-12-07-v0.3-small-plugin.md (what 0.3 removed and kept); docs/decisions-index.md (which records still hold)
hooks:          hooks/README.md (the template hooks; no guard pack since 0.3), references/antibehavior-catalog.md
hook_rules:     references/hook-generation.md (a project's own generated rules), hooks/starter-guard.mjs
host_behavior:  references/current-platform-contract.md wins over dated claims elsewhere
dispatch_rules: references/conductor-standard.md sections 2 to 4; references/build-pipeline.md "Executor" and "Dispatch assembly"
executor:       workflows/eidolon-pipeline.js and scripts/eidolon-pipeline.test.mjs
roster:         references/personas/*.md and references/persona-template.md; agents/ is generated from them by scripts/emit-agents.mjs, never edited by hand
installer:      scripts/install.mjs and its tests; scripts/wired-detector.test.mjs and docs/migrating-from-the-guard-pack.md (a project that still runs the retired pack is refused)
```

## Gates

```yaml
# why: run these fresh after the last edit and quote the output; an earlier green proves nothing about it
tests:     node --test "hooks/*.test.mjs" "scripts/*.test.mjs"
selfcheck: node scripts/selfcheck.mjs
audit:     node scripts/eidolon-audit.mjs
personas:  node scripts/persona-lint.mjs references/personas/*.md
agents:    node scripts/emit-agents.mjs --check
dashes:    node -e 'process.exit(/[\u2013\u2014]/.test(require("fs").readFileSync(process.argv[1],"utf8"))?1:0)' FILE
```

- Quote the pass and the skipped count of every test run. A test that is skipped on the machine at hand is a defect to look at, not a pass.
- `hooks/README.md` is written by hand since 0.3: the check that compared it with the guard pack left with the pack (`docs/decisions/2026-12-07-v0.3-small-plugin.md`). When a template hook changes, change its row in the same commit.
- After changing a persona or `references/persona-template.md`, run `node scripts/emit-agents.mjs` and commit `agents/` with it.
- Never weaken a guard to make a test pass; fix a wrong gate in the open.
- Write no em or en dash in any file; selfcheck fails on one in the root documents, the references, the hook docs, the agents and the workflow scripts.
- Tests that install this checkout fail with "Installation source changed" when a tracked file is saved during the run; run the suite on a quiet tree or a copy.
- Bundles ship through Hearth from tagged commits. Do not hand-edit a bundle.
- Do not run installer writes without approval; preview first.
- Do not change visibility or rewrite history without authorization. Merge, release and publication follow the operator's current explicit instruction.
- Report what was executed separately from what was only inspected.

## Consent and boundaries

- Reuse the person's existing answers and explicit authorization; do not reopen settled scope.
- Preview installation paths and changes before writing; approval belongs to that exact plan.
- Require separate replacement consent and preserve the prior installation in backups.
- Keep Claude's native permission decisions intact; use `AskUserQuestion` when available, not as a substitute for host permission.
- If a native question control is unavailable, ask plainly; never invent a tool call or approval.
- Never weaken a guard, erase an approval boundary, or retry a denied action through another tool.
- Keep the controller's identity separate from every worker; a worker's failure must not clear another actor's state.
- Use subagents when parallel work, isolated context, specialist work, or independent verification adds evidence; work directly otherwise.
- Give each dispatched worker bounded scope and context; verify the returned state rather than repeating its report.
- Keep the Expediter controller-only; a prepared dispatch plan is not a launched worker.

## Memory and closeout

Write what broke to `docs/fixes` and what worked to `docs/insights`. Correct history with new superseding entries, not deletion. Retire guidance through the active index, `docs/decisions-index.md`. Use only observed, approved memory integrations. Optional models and services need separate dependency and data-access approval.

The person makes the final call. Report the observed result, the checks that ran, and what remains unsure. A clean gate next to a broken result is not done.
