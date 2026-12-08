---
name: eidolon
description: Sets up a project so Claude Code understands it from the first message, and runs a spec-driven build pipeline for real work on it. In setup mode Eidolon reads your repo, works out which languages and tools you use, and writes the files Claude needs to work well, a CLAUDE.md, helper skills and slash commands, a roster of specialist agents, the safety rules you choose (generated for your project, not shipped), MCP setup and the memory wiring, after one approval of its plan. In build mode it carries a work item from a spec through a plan, a parallel build, security and quality review, a cold-context verify and a committed close, and stops for you only at the edges. Use this whenever someone wants to set up, configure, or get a repo ready for Claude Code, or to build, change, or fix something in it, even if they do not say the word eidolon.
---

# /eidolon

Eidolon turns a repo into a working Claude Code environment (setup) and carries a work item through a
spec-driven pipeline in that environment (build). It does the work without asking and stops only at the
approvals of its mode (the setup plan; in a standard or high_risk build the spec and the final review, and at high_risk
the plan), for a rise in the agent count, and where an action installs something, seats an identity, deploys, or cannot be undone. Every term it uses is explained in plain words in
references/glossary.md. This file routes; the procedures live in the references named below.

## Usage

```
/eidolon                      # run on current directory
/eidolon <path>               # run on a specific repo
/eidolon <path> --dry-run     # recon + plan only, never writes
/eidolon <path> --no-capture  # skip Stage 7 (memory capture)
/eidolon <path> --no-mcp      # skip Stage 8 (MCP wiring)
```

## Modes

```yaml
# why: one entry point, two procedures; each procedure lives in exactly one file
setup:     no work item, or "set up / configure this repo"  ->  references/setup-workflow.md
build:     a work item to build, change, or fix             ->  references/build-pipeline.md
neither:   "keep doing this", a loop, a goal, a schedule    ->  not an Eidolon mode since 0.3: say so and name Claude Code's own
           /loop, /goal and /schedule (references/current-platform-contract.md, section "Unattended runs")
```

Pick by what was asked and state the mode at the top. Setup prepares the project once; build works
in it each time; build's SPECIFY stage reuses setup's recon (or takes the same read-only look) and
references/interview.md, and does not set up again. A repo with no `.claude/` folder has never been
set up: a first work item there runs setup, then build, unless the person asked for build alone.

## Invariants (every mode)

```yaml
# why: the rules that hold in both modes; the owning reference adds the rest
docs:
  facts:  declarative config blocks (yaml/toml/json), never prose
  rules:  one terse imperative line each
  why:    a header comment above the block, the only place rationale lives
verification:
  rule:    no generated command ships unverified; tag every claim EXTRACTED|INFERRED|AMBIGUOUS
  state:   verify that a tool CHANGED STATE (files, rows, tokens), not that it reported success
  fanout:  probe a fan-out with ONE item and verify the change before scaling
  triage:  root-cause a failing tool BEFORE working around it
  done:    done means the outcome was observed, never merely that a gate ran green
consent_gates:
  rule:    do the work without asking; pause only at the mode's approvals (the setup plan; in a standard or high_risk
           build the spec and the final review, and at high_risk the plan), for a rise in the agent count, and where
           an action installs, seats an identity, deploys, or cannot be undone
  moments: install a skill or plugin | seat the primary persona | deploy | run an irreversible operation | dispatch destructive work
  shape:   one AskUserQuestion each, with who is harmed if the answer is wrong; never a typed menu
orchestration:
  standard:   references/conductor-standard.md governs how work is split, dispatched and checked
  delegation: work directly when the task is small; fan out when parallel work, isolation or an independent check adds evidence
  plan:       standard and high_risk work get a wave plan before the first fan-out (references/templates/wave-plan.md)
  count:      say the number of agent runs before launch; raise it only with a yes
  personas:   every pipeline dispatch seats a roster persona (agents/, or eidolon:NAME from the plugin); the Expediter seat is the main session's only
  brief:      every dispatch carries the brief contract (references/templates/brief.md) and a line that starts "Done-check:"
  models:     model and effort per role come from the persona's agent file, named by alias (conductor-standard.md section 4)
  executor:   workflows/eidolon-pipeline.js on the Workflow tool, which a standard or high_risk build needs (Claude Code 2.1.154 or newer);
              trivial work is dispatched directly
  fix_loop:   at most two fix rounds; a third red re-plans
  stops:      a build stops for the person only at its tier's stops and at a consent moment (references/build-pipeline.md)
safety_rules:
  default:   Eidolon wires no hooks; setup generates the rules the person chooses (references/hook-generation.md)
  isolation: not Eidolon's job. Permission deny rules, git, and Claude Code's sandbox or a container where the platform has one
             (the sandbox does not run on native Windows); setup prints that advice and changes no such setting
  retired:   the guard pack of 0.1 and 0.2 is gone, and the installer refuses a project that still runs it
             (docs/migrating-from-the-guard-pack.md)
  posture:   every hook, generated or template, is a lexical check on one tool call: defense in depth, never a sandbox (hooks/README.md)
```

## What you must do when invoked

`<skill root>` below is the folder this file was loaded from.

1. If no path was given, use `.`; do not ask for one.
2. Run `node <skill root>/scripts/check-updates.mjs` (two requests to GitHub at most once a day; it
   writes only a small cache file, `eidolon/update-check.json` under `$XDG_CACHE_HOME` or `~/.cache`;
   `EIDOLON_UPDATE_CHECK=0` turns it off). If it prints `UPDATE AVAILABLE`, name both versions and
   ask once, with AskUserQuestion, whether to update now. On yes, update the copy that is loaded: for
   the plugin, `claude plugin update eidolon@hearth`; otherwise `npx -y eidolon-hearth@latest --yes` for
   the user copy, with ` .` added for a project copy. Keep one copy per machine: a user copy wins over a
   project copy of the same name (references/current-platform-contract.md). Without Node, give the
   release link from that line. On no, or on any skipped line, continue and do not ask again this session.
   If the update is refused because the project still runs the retired guard pack, give the person the refusal as it
   is printed: the unwire is theirs to run in a terminal.
3. Pick the mode from the request and say which. Read the owning reference in full before acting on
   it, once per session and again after a compaction.
4. Follow its stages in order; a flag skips only the stage it names. Setup stops once, for approval of
   its plan, plus the consent moments. A build stops only at its tier's stops, at a consent moment and for a rise
   in the agent count; a trivial build has no tier stop.
5. Dispatch through the conductor standard: a wave plan for standard and high_risk work, a persona and
   a done-check on every brief, state read back after every agent.
6. Before closeout, run the project's own gates (its CLAUDE.md) and quote their output, and run
   `node <skill root>/scripts/persona-lint.mjs FILE` on any persona or agent file Eidolon wrote. When
   the work changed Eidolon itself, run the gates in Eidolon's own CLAUDE.md.
7. Do not declare done while any AMBIGUOUS item or unverified finding stands.

## Read next

```yaml
# why: every reference by path with the one thing it owns; open the one the task needs
start:
  references/glossary.md: every Eidolon term in plain words
  docs/decisions/2026-12-07-v0.3-small-plugin.md: what 0.3 removed, what it kept, and why
procedures:
  references/setup-workflow.md: the setup stages, from recon to a seated persona, with one plan approval
  references/build-pipeline.md: the spec-to-close pipeline, tiers and stops, the executor, dispatch assembly
  references/interview.md: the question bank, the brain dump, the reflect-back format
  references/hook-generation.md: a project's own safety rules: permission rules, hookify rules, the starter guard
  references/token-economy.md: the vetted compressors, graphs and presets; the Stage 4 offer
templates:
  references/templates/spec.md: the spec a build writes at SPECIFY
  references/templates/wave-plan.md: the wave plan a build writes at PLAN
  references/templates/brief.md: the prompt every worker starts from
orchestration:
  references/conductor-standard.md: delegation, the wave plan, personas and briefs, model tiers, supervision, stops
  workflows/eidolon-pipeline.js: the build executor, a Workflow script
  references/review-swarms.md: the engineering, code-review, trust-and-safety and ship swarms
  references/persona-template.md: persona construction, the rail, Reasoning, Brief contract, primary persona
  references/problem-solving-frameworks.md: the root-cause frameworks a persona picks by finding shape
  references/personas/: the roster, one file per persona; agents/ holds the runnable agent files made from it
  references/architect-synthesis.md: one ordered disposition of every finding
  references/cross-session.md: verification from a self-contained packet in a separate session
skills:
  references/skill-authoring.md: how Eidolon authors a skill for itself from a proven gap
  references/example-skill/: a worked, lint-clean example skill
safety:
  references/security-policy.md: what an agent reads before sensitive work
  references/security-swarm.md: the red and blue method and the anti-handwave gates
  references/antibehavior-catalog.md: each drift, its owner, and the check that catches a miss
  hooks/README.md: the template hooks and the starter guard: what each does, how a hook answers, known limits
host:
  references/current-platform-contract.md: verified host behavior; wins over dated claims elsewhere
  references/git-hooks-path.md: effective Git hook paths for recon, capture and verify
  references/explain-mode.md: plain-language teaching at any stage on request
  references/partner-notes-template.md: the working-with-Claude notes emitted at Stage 3
```

## Proof of life (Eidolon itself)

```bash
node --test "hooks/*.test.mjs" "scripts/*.test.mjs"   # the suites; 0 fail
node scripts/selfcheck.mjs                            # hooks parse, agents match personas, no em or en dash
node scripts/eidolon-audit.mjs                        # every path a document names resolves; personas pass the rail
```
