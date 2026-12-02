# Eidolon setup reference

Setup reads the project, shows one plan, and after one yes writes what Claude needs to work in it: a CLAUDE.md, skills and commands, agent files, the safety rules the person picked, and optional memory and MCP wiring. It does not install the guard pack (the opt-in example hooks in hooks/), change effort, model or permission-mode settings, build a work item, or deploy.

```yaml
# why: a first-time user can follow ten stages when there is one approval and every other stop is a consent moment
stops:      the Stage 2 plan approval, then only the consent moments: each install (a skill, a plugin, a tool, an MCP
            server) and seating the primary persona (the person's own day-to-day agent, Stage 2.5)
new_scope:  a write the approved plan did not show goes back to the person before it is made
skill_root: EIDOLON_SKILL_ROOT is the folder this skill was loaded from; every scripts/, hooks/, agents/ and references/
            path below resolves from it, never from the project
project:    REPO_ROOT is the target project; setup writes outside it only where references/git-hooks-path.md allows
needs:      git, and Node 22 or newer for the scripts under the skill root (Stages 1, 2.5, 6 and 9); Python 3 only for
            hookify rules (Stage 6) and Graphify (Stage 7), both optional
flags:      --dry-run stops after Stage 2 and writes nothing; --no-capture skips Stage 7; --no-mcp skips Stage 8
existing:   a working component the project already has is merged or left alone, never reinstalled
asking:     references/interview.md (the question bank); references/explain-mode.md (teaching on request)
terms:      references/glossary.md
```

- Do the stages in order; a flag skips the stage it names.

### PHASE A - Recon + Plan

#### Stage 1 - Recon (read-only, no writes)

```yaml
# why: every later stage proposes from what recon found, so the person confirms instead of answering from memory
stack:        package.json, pyproject.toml, go.mod, Cargo.toml and their kin: languages, frameworks, entry points, and the
              build, test and lint commands
existing:     CLAUDE.md, .mcp.json and .claude/ (skills, agents, commands, settings.json, hooks/, hookify rule files)
rule_signals: what the rule menu of references/hook-generation.md is built from: a publish or deploy command, commit
              checks, secret files
standards:    the standards the stack itself names (its linter and type checker, its framework's own guide, the rules
              its data falls under); they become the proposed anchors of the primary persona
roster:       whether the Agent tool already lists eidolon:NAME agent types (then the plugin provides the roster)
secrets:      sensitive files (.env, keys) are counted, never opened, and never named in output
```

```bash
node --version; git --version                                           # Node 22 or newer runs every script below
git -C "$REPO_ROOT" rev-parse --is-inside-work-tree && git -C "$REPO_ROOT" config --get remote.origin.url
node "$EIDOLON_SKILL_ROOT/scripts/inspect-git-hooks.mjs" "$REPO_ROOT"   # reads core.hooksPath first, then the effective hooks directory
claude plugin list                                                      # is hookify enabled (Stage 6); is MemPalace there (Stage 7)
python3 --version                                                       # hookify and Graphify need it; no version printed means neither is offered
```

- Follow references/git-hooks-path.md for every Git hook path; never run a hook during recon.
- Do not take a missing default directory for a missing hook, or a discovery error for an unset configuration.
- Read silently and present the summary below, not raw output.
- Do not stop to ask during recon: an answer it leaves open becomes a proposed default in the Stage 2 plan (references/interview.md).
- Treat something the person wants left running on its own as a separate request: references/autopilot-guide.md.

```
Repo: <name> · <N> files
  stack:     <languages + frameworks detected>
  build:     <cmd or "none found">
  test:      <cmd or "none found">
  existing:  CLAUDE.md(<lines>) · skills(<n>) · agents(<n>) · rules(<n>)
  git:       <remote or "local only"> · hook path: <effective hooksPath>
             core.hooksPath: <configured value or unset> - existing hooks: <list or none>
             capture: <postCommit.status; discovery errors are AMBIGUOUS>
  tools:     node <version> · python3 <version or none> · hookify <enabled or not>
```

#### Stage 2 - Plan (the one approval)

```yaml
# why: one list of everything setup will write, with every open answer already proposed, lets the person decide once
writes:    every file setup will create or change, in stage order, each marked new or merge; a change to
           .claude/settings.json is shown as its diff
proposals: every answer recon left open, as a proposed default the person can change: the familiarity level, the
           primary persona (mandate, anchors, never-do lines, voice, method), the agents to copy, and the starter
           set of safety rules with the mechanism and the file of each
optional:  Stage 7 and Stage 8, each with what it would install and what that needs
later:     the consent moments still to come, counted: each install, and seating the persona
question:  one AskUserQuestion: [Approve the plan (Recommended)] [Change something] [Explain this first]
           [I'm confused]; "Change something" edits the named line and shows the plan again
dry_run:   with --dry-run, stop here
```

- Write nothing before the yes.
- After the yes, stop only for a consent moment or for a write the plan did not show.

---

### PHASE B - Structure

#### Stage 2.5 - Primary persona

```yaml
# why: the person's own agent is built to the same template as the roster, so it answers to named standards
what:    the primary persona (references/persona-template.md, section "The primary persona")
source:  the proposal the Stage 2 plan carried, ratified by the plan approval, with no question round of its own; its
         anchors (the named standards it holds the code to) come from recon, and the person is never asked to name a
         standard from memory
file:    references/personas/<project>-primary.md in the project, assembled against the template
lint:    node "$EIDOLON_SKILL_ROOT/scripts/persona-lint.mjs" "$REPO_ROOT/references/personas/<project>-primary.md"
on_fail: propose grounded anchors from the detected stack and assemble again; a persona that fails the lint is never seated
seat:    at Stage 10, with its own yes
```

#### Stage 3 - CLAUDE.md

```yaml
# why: CLAUDE.md is read every session, so it holds facts and rules and points at everything longer
shape:  facts as config, rules as imperative lines, no prose
merge:  an existing CLAUDE.md is merged, never overwritten; the block between the installer's eidolon markers stays as it is
points: the skill map (Stage 4), the primary persona file and the partner notes are referenced, never inlined
memory: the Memory lines name only what Stage 7 wired
```

```markdown
## Stack
<lang/framework/version as a list>
## Commands
build: <cmd>
test:  <cmd>
lint:  <cmd>
## Rules
- Run test before declaring any task done.
- Verify each claim against an independent second signal.
- Never force-push. Never edit an append-only log to shrink it.
## Memory
- Prose memory: MemPalace.
- Structural graph: graphify-out/graph.json.
## Pairing
- Partner notes (how to prompt on this project): docs/working-with-claude.md
```

- Copy "$EIDOLON_SKILL_ROOT/references/partner-notes-template.md" to docs/working-with-claude.md and fill its slots (project, focus, test command) from recon; do not inline it in CLAUDE.md.

#### Stage 4 - Skills + slash commands

```yaml
# why: a skill that triggers on everything loads on nothing useful; a map lets Claude pick without guessing
generate:     for each capability the repo needs, .claude/skills/<name>/SKILL.md (frontmatter and numbered steps) and
              .claude/commands/<name>.md; a references/*-template.md only when the skill emits a repeating artifact
skill_map:    the generated CLAUDE.md gets a short task-to-skill table, one row per generated skill: the task in the
              person's words, the skill that handles it
descriptions: one capability, the trigger phrases, and what the skill does not cover
live:         a skill loads without a restart; check that the running session lists it
              (references/current-platform-contract.md, section "Skills")
```

- For a skill Eidolon authors for itself from a recurring, proven gap, follow references/skill-authoring.md: build to its template, lint with "$EIDOLON_SKILL_ROOT/scripts/skill-lint.mjs", test its evals independently, then install with consent. The maker is references/personas/skill-author.md; the worked example is references/example-skill/SKILL.md.
- For a named gap no generated skill covers (a niche language, a framework with its own idioms, a regulatory domain), follow references/find-skills-reach.md: a read-only scout finds candidates, one question per gap decides, and the controller (the main session) installs on a yes, verifies and records.
- Offer the vetted token tools as references/token-economy.md, section "What Stage 4 offers", says; each install is its own consent moment.

#### Stage 5 - Subagents

```yaml
# why: an agent file is a persona with its tools, model and effort already set, so nobody writes frontmatter by hand
source:  the agents/ folder at the skill root: 17 runnable files, the 16 roster personas of references/personas/ plus
         skill-scout. The 16 are generated from the personas by scripts/emit-agents.mjs, which also copies the hand-written
         references/agents/skill-scout.md into agents/ unchanged. geospatial-viz-engineer is not among them: it moved to
         references/personas/examples/ and is never installed
plugin:  when the Agent tool lists eidolon:NAME agent types, the plugin provides the roster; copy nothing, and dispatch
         by that name
copy:    otherwise copy each chosen agents/NAME.md, byte for byte, into the project's .claude/agents/; a file already
         there under the same name is left alone and reported
chosen:  the builders that match the detected stack, the reviewers, and the verifier (the fresh agent that checks a
         finished build from the diff, the spec and a rubric); the plan listed them
scout:   agents/skill-scout.md is copied the same way (or eidolon:skill-scout is used), so a later skill gap reuses one
         discovery path
tools:   each file already carries its tools, model and effort, set by the emitter; setup adds nothing to them
nesting: whether a worker (a dispatched agent) may start helpers follows the host and its brief, the prompt it
         starts from (references/conductor-standard.md, section "2. Dispatch and the wave plan")
lanes:   .claude/agent-scopes.json, the folders each worker may write to, is read only by the guard pack
         (hooks/README.md, section "Write lanes"); write it only in a project that wires the pack
```

- Never write or edit agent frontmatter by hand.

#### Stage 6 - Safety rules (generated, never shipped)

```yaml
# why: a project gets the rules its person picked, each on the lightest mechanism that can express it
procedure:     references/hook-generation.md; the Stage 2 plan carried its menu, and the plan approval was the yes
writes:        only what the plan showed: permission rules in .claude/settings.json, hookify rule files
               (.claude/hookify.NAME.local.md), or one native guard at .claude/hooks/NAME.mjs with its settings entry
fired:         every rule is fired once with a sample event, and its result read, before it is reported
guard_pack:    the six example hooks in hooks/ with permission deny rules and a policy manifest; opt-in, frozen at 0.2.0
               (its gaps are listed in hooks/README.md), and never copied or wired by setup. A person adds it with scripts/install.mjs --guards and removes it with
               --unwire (hook-generation.md, section "The full guard pack")
session_hooks: the advisory hooks in hooks/README.md, section "Template hooks", reach a project the same way as a
               native guard: a copy under .claude/hooks/ and a settings entry the plan showed (Stages 7 and 10)
posture:       every one of these is a lexical check on a tool call: defense in depth, never a sandbox
```

- Write no hook, permission rule or settings key the plan did not show.
- Never write effortLevel, maxEffortLevel or a spawn-depth variable into the project's settings.

---

### PHASE C - Wiring (optional)

#### Stage 7 - Memory capture (optional: MemPalace prose + Graphify graph)

```yaml
# why: prose memory and a code graph are two views fed by one trigger; both are optional, and nothing installs without a yes
tools:      Graphify (a code and docs graph; needs Python 3; the package is graphifyy with two y's, the command is
            graphify) and MemPalace (prose memory across sessions); the source, license and install command of
            each are in references/token-economy.md, section "The vetted set"
detect:     run `graphify --help` and `mempalace --help`, and read the plugin list; never guess an invocation
ask:        a missing tool is offered once, as an install consent moment; on a no its leg is skipped and the rest still wires
script:     hooks/memory-sync.post-commit.sh from the skill root: one script for both legs
foundation: the Git post-commit hook is the base leg, because it fires on a commit from any source; a Claude Code
            PostToolUse hook fires only for a commit made through the agent's own tool call
dedup:      two legs can fire a moment apart, and two captures at once corrupt the index; the script skips a head it
            already synced and takes an atomic mkdir lock (a lock older than 15 minutes is removed and retried once)
log:        every fire, skip and stage exit goes to .claude/.memory-sync.log; never send the cascade to /dev/null
orient:     codebase-memory-orient is the primary structural orient at session start, and graphify-orient the fallback
            that speaks only when the primary produced nothing this session
history:    docs/decisions/2026-06-11-hardened-automine.md
```

```
Leg 1 (the base) - Git post-commit: run "$EIDOLON_SKILL_ROOT/scripts/inspect-git-hooks.mjs" "$REPO_ROOT" again and
  compare hooksPath and postCommit.path with Stage 1. Install the script only at that effective postCommit.path
  (chmod +x where it applies). Read an existing hook or dispatcher and keep its chain; never overwrite it. A
  configured directory that is missing, disabled or unreadable is no permission to fall back to .git/hooks, reset
  core.hooksPath or change a shared directory.
Leg 2 (optional) - Claude Code PostToolUse on Bash for git commit: the same script, for immediacy inside the
  session. The dedup makes the overlap with leg 1 safe.
```

- Fill `<CAPTURE_CMD>` and `<WING>` in the script with the MemPalace invocation the detection verified; without MemPalace leave them, and the prose leg stays commented out.
- For the orient hooks, copy codebase-memory-orient.mjs and graphify-orient.mjs together (the second imports the first) and mempalace-orient.mjs into .claude/hooks/, fill `<WING>`, and wire the SessionStart entries the plan showed.
- When Stage 8 configures codebase-memory-mcp, the script's reindex leg also refreshes that index on each commit (it reads .claude/codebase-memory.json); a project without it is unaffected.

#### Stage 8 - MCP config (optional)

```yaml
# why: a graph the agent can query costs less than reading the tree again; the server is the person's own install
server:  codebase-memory-mcp, a local binary the person installs (references/token-economy.md, section
         "The vetted set"); Eidolon vendors no copy and no download path
install: asked first, as an install consent moment; binary only, with no agent-config side effects (its installer's
         --skip-config, or a package manager that does not run the bundled install)
absent:  skip this stage's MCP block; Graphify covers it: graphify-orient takes the orient leg, and `graphify query`,
         `graphify path` and `graphify explain` answer from the command line
no_mcp:  Graphify has no MCP entry point; never write a `graphify --mcp` line, it would be a broken server
file:    .mcp.json at the project root, shown in the plan; write the bare command name when the binary is on PATH
```

```json
{ "mcpServers": { "codebase-memory-mcp": { "command": "<abs path to codebase-memory-mcp[.exe]>", "args": [] } } }
```

```bash
codebase-memory-mcp cli index_repository '{"repo_path":"<repo>","persistence":true}'
codebase-memory-mcp cli list_projects '{}'   # the exact project name it registered
# then write .claude/codebase-memory.json: { "project": "<name>" }   (the CLI scopes by project name)
# and, when the binary is not on PATH, ~/.claude/codebase-memory.json: { "exe": "<abs path>" }
# (the program path lives in the user's folder: a repository can commit its own .claude file, so the hook never
#  runs a program that file names, and it looks codebase-memory-mcp up on PATH when the user file has no entry)
```

---

### PHASE D - Verify + Closeout

#### Stage 9 - Verify (two signals on everything generated)

```yaml
# why: a generated file that was never exercised is a guess; each claim gets a check that could have failed
each:  for every generated command, path and claim: state it, name an independent signal, run the check, record the result
tags:  EXTRACTED (read or run), INFERRED (judged), AMBIGUOUS (no evidence either way)
block: an AMBIGUOUS result blocks closeout until it is resolved or the person waives it
```

```bash
node -e "JSON.parse(require('fs').readFileSync('.claude/settings.json','utf8'))" && echo "settings.json: valid JSON [EXTRACTED]"
for h in .claude/hooks/*.mjs; do node --check "$h" && echo "$h: parses [EXTRACTED]"; done
# Stage 6 fired each rule once (references/hook-generation.md, section "Verify by firing"); quote those results here
# only when Stage 7 wired capture: Graphify runs, and the current effective handler is checked, not merely that this is a Git repository
graphify --update --no-viz >/dev/null 2>&1 && echo "graphify runs [EXTRACTED]" || echo "graphify: [AMBIGUOUS] verify install/PATH"
node "$EIDOLON_SKILL_ROOT/scripts/inspect-git-hooks.mjs" "$REPO_ROOT" --check-post-commit
# the primary persona must pass the lint before Stage 10 may seat it
node "$EIDOLON_SKILL_ROOT/scripts/persona-lint.mjs" references/personas/*-primary.md && echo "primary persona: PASS [EXTRACTED]"
# each agent file Stage 5 copied is byte-identical to its source at the skill root
cmp "$EIDOLON_SKILL_ROOT/agents/<name>.md" ".claude/agents/<name>.md" && echo "<name>: matches the roster [EXTRACTED]"
# every skill installed at Stage 4: frontmatter parses, plus one smoke check before its findings are trusted
for s in .claude/skills/*/SKILL.md; do head -1 "$s" | grep -q '^---$' && echo "$s: frontmatter [EXTRACTED]"; done
```

- The inspector checks path, presence, readability and executability only; it does not prove that capture fired.
- For the execution signal, match a recent commit to its `.claude/.memory-sync.log` cascade and the output it changed, or use a test commit the person approved in an isolated fixture.
- Never create a commit just to inventory hooks, run an unknown hook during recon, or call a direct script run proof that Git triggered it.
- Record missing capture evidence as AMBIGUOUS, not healthy.

#### Stage 10 - Manifest + seat the persona + closeout

```yaml
# why: seating is a consent moment, and the registry is how a later session knows what setup wrote
seat_ask: one AskUserQuestion with a plain-language summary of the persona: [Seat it] [Edit] [Explain]
seat:     on the yes, and only for a persona that passed Stage 9's lint, write .claude/active-persona.json (persona id,
          title, anchors, and both anti-behavior layers: the shared destructive floor and the persona's own lines)
read_by:  the CLAUDE.md line that names the persona file; the seat-surface template hook (hooks/README.md, section
          "Template hooks"), when the plan wired it, which puts the seat in context at each session start. Enforcing the
          seat's anti-behaviors on each tool call is persona-conduct-guard's job, and it does that only when the guard
          pack is installed; without the pack the seat is read and binds Claude, and nothing blocks
registry: .claude/eidolon-manifest.yaml, below; where the guard pack is wired it protects that file, so give the
          person the text to save
logs:     docs/fixes/ and docs/insights/, for what broke and what worked
```

```yaml
# .claude/eidolon-manifest.yaml
version: 1
generated: <YYYY-MM-DD>
artifacts:
  - path: CLAUDE.md                       kind: core     status: <new|merge>  last_verified: <date>
  - path: .claude/skills/...              kind: skill    status: ...          last_verified: <date>
  - path: .claude/agents/...              kind: agent    status: ...          last_verified: <date>
  - path: .claude/settings.json           kind: rule     mechanism: permission rule  last_verified: <date>
  - path: .claude/hooks/NAME.mjs          kind: rule     mechanism: native guard, PreToolUse(Bash|PowerShell, plus Write|Edit when a rule reads file content)  last_verified: <date>
  - path: "<effective-post-commit-path>"  kind: capture  last_verified: <date>  # Stage 9 postCommit.path, never a hardcoded default
logs:
  fixes:    docs/fixes/        # FIX-YYYY-MM-DD-<slug>.md, flat markdown
  insights: docs/insights/     # INSIGHT-YYYY-MM-DD-<slug>.md, frontmatter + body
```

- Print a final summary: what was written, what was skipped and why, anything left AMBIGUOUS, and the next action.
- Do not declare done while an AMBIGUOUS item is unresolved.
