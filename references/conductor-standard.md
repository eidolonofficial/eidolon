# The conductor standard

The operating rules for the controller: the main session that holds one build from spec to
close, also called the conductor. It plans, dispatches workers, checks their work by state,
merges, and authors the commit of record. The build procedure is references/build-pipeline.md.
Terms are in references/glossary.md. Other files cite the sections below by number and by heading,
so both stay fixed.

## 1. What the controller does

```yaml
# why: the controller's value is at the seams between agents: the plan, the checks and the merge
delegation:   work directly when the task is small or each step depends on the last; fan out
              (dispatch several agents at once) when the work is parallel, when isolation
              protects context, or when an independent check adds evidence
plans:        writes the wave plan for standard and high_risk work (section 2)
checks:       reads state after every agent returns; a report is a claim (section 5)
runs_gates:   runs the gate (the project's own check commands) itself before the commit of record,
              and judges it against the expected output, never an exit code alone; where the
              project states none, the runner's summary shows 0 failures and at least as many tests
              as at the pre-run commit
merges:       resolves conflicts, checks the changed files against the plan, and authors the
              commit of record
guard_infra:  edits hooks, loop commands and the loop queue itself; a worker never does
```

- Pick the tier by risk before choosing how to work (references/build-pipeline.md, section "Tiers and human stops").

## 2. Dispatch and the wave plan

```yaml
# why: a fan-out launched before it is planned spends tokens on a guess; the plan is cheap, and
#      it is what a resumed session and a reviewer read to see what was meant
when:        standard and high_risk work, before the first fan-out; trivial work needs none
file:        .claude/waves/<date>-<slug>.md, filled from references/templates/wave-plan.md
             (a wave is one round of agents launched together)
outcome:     the signal the work exists for, named before work starts (section 6)
inventory:   a read-only look at the files, data and running state the work touches
items:       the work items; each has an id, a goal (the outcome it makes true, in one sentence), a
             write root (the files it may change), disjoint from that of every item that runs beside
             it, its exclusions (what it must not touch), its dependencies, a persona, a model and an
             effort (section 4), a done-check (the command or observation that proves the item), and
             may have a budget; the plan also has a default budget for an item with none
count:       the number of agent runs, written as arithmetic: steps + 1 gate + lenses + 1 architect
             (SYNTHESIZE) + 1 verifier (VERIFY), and at most 3 more per fix round (references/templates/wave-plan.md)
stops:       the human stops this build will make (section 8)
resume:      an existing plan is reused when it still matches the tree; it is a planning
             artifact and need not be newer than the session
```

- Write the plan before the first fan-out; a plan written after it is a log.
- Give every item a write root and a done-check; an item with neither is not ready.

```yaml
# why: independent work waits on nothing, and a count the person never saw is a bill they never agreed to
together:      independent items launch in one controller message; only a true dependency runs in order
size:          the count is sized to the work and stated in the wave plan before launch (said, not
               asked, where the tier has no plan approval); it rises only with the person's yes
no_silent_cap: a run that covers less than its plan says what it left out
prompts:       every prompt stands alone, because a worker sees none of the conversation; a
               worker may read the plan file
isolation:     items whose write roots overlap run in order, as one chain; to run them in parallel,
               dispatch them directly under worktree isolation (each agent in its own git worktree)
               and merge them before any gate, because the executor (references/build-pipeline.md,
               section "Executor") starts every agent in the caller tree
commits:       a worker in its own worktree may commit to its own branch; the controller merges,
               runs the gate and authors the commit of record
nesting:       a worker may dispatch its own helpers when its brief says so, within what the host
               allows (references/current-platform-contract.md, section "Subagents at run time")
```

- When the stated count cannot cover the work, say what remains and ask once: raise the count or narrow the scope.

```yaml
# why: the opt-in guard pack (the example hooks in hooks/, wired only by scripts/install.mjs --guards)
#      is stricter than this standard; these are properties of the pack, not rules of the standard
plan_ask:        asks before a write-capable dispatch (one to an agent that can write files) when
                 no plan file in .claude/waves/ is newer than the session
done_check_ask:  asks on a write-capable brief with no line that starts "Done-check:"
worker_dispatch: blocks a worker that dispatches, so nesting is off while the pack is wired
destructive_ask: asks on a dispatch whose text names destructive, deploy or sensitive-data work
log:             writes each dispatch, with its model and effort, to .claude/.dispatch-log.jsonl
posture:         defense in depth made of lexical checks, never a sandbox; the details and the
                 known gaps are in hooks/README.md
```

## 3. Personas and briefs

```yaml
# why: a worker with no persona has no standard to hold the work to and no declared limits; a
#      worker with no brief guesses
seat_required:   every dispatch inside the pipeline seats a persona (gives the agent a named role
                 with anchors and limits): one from the roster in references/personas/, or a hired expert
direct_work:     small direct work by the controller needs no persona
how_seated:      by agent type where agent files are installed, else by the persona text at the top
                 of the prompt (references/build-pipeline.md, section "Dispatch assembly")
agent_files:     agents/ holds one runnable file per persona, generated from references/personas/*.md
                 by scripts/emit-agents.mjs; setup copies the chosen ones into the project's
                 .claude/agents/, and a plugin install offers them as eidolon:NAME with no copy
no_anchor:       a persona that names no framework anchor is not seated (scripts/persona-lint.mjs)
controller_only: the Expediter seat (the controller's own orchestration persona), and any persona
                 whose title carries [CONTROLLER-ONLY], is never given to a worker
primary:         the primary persona (the person's own house agent) is seated once, at setup, with
                 consent, in .claude/active-persona.json; a worker never writes a seat file
hire:            when recon names a gap no roster persona anchors, generate an expert to the
                 template, lint it and name it in the wave plan; at high_risk the person approves
                 it with the plan (references/find-skills-reach.md, section "Hiring an expert persona")
brief:           every dispatch carries the Brief contract (references/persona-template.md, section
                 "Brief contract"), filled from references/templates/brief.md; a brief is the
                 prompt a worker starts from, and the worker returns summary, files_changed,
                 tests_written, red_then_green, evidence, not_done and central_claim, the seven
                 fields of the executor's build report
reasoning:       every claim states its cause, mechanism, falsifier and evidence, the controller's
                 included (references/persona-template.md, section "Reasoning")
```

## 4. Model tiers

```yaml
# why: route by role and risk, not by habit; stronger tiers judge and cheaper tiers carry volume
# what the host does with a model or an effort value: references/current-platform-contract.md
tiers:
  - tier:    driver chair
    models:  [fable, opus]
    effort:  the session's own setting; the person chooses it
    use:     the controller: planning, synthesis, merge, guard edits
  - tier:    premium judgment
    models:  [opus]
    effort:  [high, xhigh]
    use:     security and trust review, verification and code review (the roster puts qa-test-lead
             and verifier here), architecture synthesis, a failed item a re-plan moves up
  - tier:    workhorse
    models:  [sonnet]
    effort:  [medium, high]
    use:     build chains, research, tests, a narrow check of one file or one fix
  - tier:    fast mechanical
    models:  [haiku]
    effort:  [low, medium]
    use:     bounded low-risk mechanical edits, inventories, reformatting; the cavecrew presets
             (references/token-economy.md) fit here, with the persona line and the done-check
             still in the brief
```

- Pick the tier by risk; file count picks nothing.
- Take model and effort from the persona's agent file; state them per item in the wave plan.
- Let a brief lower a worker's tier; never raise it above the worker's agent file.
- A re-plan may move a failed item one tier up, to a persona whose agent file sits at that tier.
- Name models by alias only (fable, opus, sonnet, haiku, inherit); an alias resolves to the current generation.

## 5. Supervise by state

```yaml
# why: a report is what an agent claims; state is what is true on disk
reports_are_claims: an agent's "done", and an executor's status, is a claim to check before gating
                    or committing
state_is_truth:     the files on disk, git status and the diff against the plan's write roots, the
                    gate output the controller ran itself, and the process table
commit_proof:       a commit is proven by finding it in history by its hash or exact message, never
                    by exit code 0
visual_proof:       a visual result is proven by a fresh screenshot or render the controller opens,
                    never by a claim that it rendered
no_lease:           agents are checked by state and by their completion notices; none is stopped
                    because a timer ran out, and no check is owed every turn
followed:           a launched agent or workflow is followed to its completion notice; nothing is
                    left running at close
stop_on_evidence:   stop an agent through the host only on evidence: an error notice, a write
                    outside its write root, or state that contradicts its report; confirm it
                    stopped, then start a fresh one with the current state in its brief
never_edit_live:    never edit the files of an agent that may still be running
```

## 6. Done is the outcome

```yaml
# why: a green suite beside a broken product is the standard failure
name_first:     name the outcome signal the work exists for before starting, and verify that
                signal before saying done
not_the_gate:   done means the outcome was observed, never merely that a gate ran green
verify_by_exec: verification runs the thing and observes the result; reading code to predict its
                behavior is a hypothesis
two_signals:    one reading is a hypothesis; at standard and high_risk a claim of done rests on two
                independent signals, one of them the cold-context verify (a fresh agent that sees
                only the diff, the spec and a rubric; references/build-pipeline.md)
stale_process:  a gate that passes while a running process still serves the old build proves
                nothing; after a change to a running process, restart it and confirm the new build
                serves (a new process id, a reset uptime or a build stamp), or state how the gate
                exercises the changed code on disk
```

## 7. Reading ahead (the spec foundry)

```yaml
# why: the next item should start from a ready spec, and a read costs less than a wrong build
what:       optional read-only work ahead of the build: the next spec, API research, design notes
read_only:  it changes no project file and commits nothing; its output goes into the plan, marked
            SPECULATIVE
ratify:     SPECULATIVE output changes no plan item and no queue until the person accepts it
sources:    an API claim cites the docs of the version installed in this project; recall is not a source
counted:    foundry agents are in the wave plan's count like any other
variant:    the memory-audit wave (references/loop-suite.md, section "Memory-audit wave")
```

## 8. Human stops at the edges

```yaml
# why: a stop in the middle of a run stalls every agent behind it; a person decides best before
#      work starts and when the whole result is in front of them
edges_only:      a build stops for the person only at its tier's stops, at a consent moment, and for
                 a rise in the agent count (section 2); it makes no other stop
tier_stops:      listed per tier in references/build-pipeline.md, section "Tiers and human stops"
repeats:         a stop repeats when what it approved changes: a changed spec, or at high_risk a
                 changed plan
consent_moments: install a skill | seat the primary persona | deploy | run an irreversible
                 operation | dispatch destructive work; each asks at any tier, and none counts as
                 a tier stop
before_launch:   a consent moment that falls inside a planned run is asked before the run starts;
                 an executor run cannot pause for a person
how_asked:       one question per decision, with who is harmed if the answer is wrong; the final
                 review asks its rows together, in one round; AskUserQuestion where the host has it,
                 plain words where it does not; never a typed menu
findings:        one table and one decision round (references/architect-synthesis.md, section
                 "The disposition table")
limits:          what the person said the work must never do is a hard limit in the spec and in
                 every brief
```

## 9. Resolve uncertainty by climbing the ladder

```yaml
# why: a guess shipped as fact is a confident wrong; climb only as far as the stakes require
no_guessing:     nobody proceeds on an unverified assumption; an assumption stated as fact is a defect
rung_1_check:    a checkable fact (a flag, a path, an API signature, a version): look it up and cite it
rung_2_research: a question with several facets (a deploy target, a library choice with real
                 tradeoffs): parallel research legs, one per facet, each citing sources, counted
                 in the plan; the controller writes one brief with a recommendation
rung_3_branches: research left no dominant answer: a branch analysis with the best, worst and
                 likely case per option
rung_4_person:   a business or one-way choice (a budget, an auth model, canonical data) belongs in
                 the spec the person approves; found later, it changes the spec, and the changed
                 spec goes back for approval (section 8)
artifacts:       the research brief and the branch analysis are files with citations; hedged
                 language in shipped output stays a defect
```

## 10. Minimum viable code

```yaml
# why: the best code is the code never written; reading line count as progress is the failure here.
#      This section limits how much is written. Sections 5, 6, 8 and 9 hold at full strength on
#      whatever is written. The ladder is the ponytail doctrine (CREDITS.md, references/token-economy.md).
ladder:          # climb before writing code; stop at the first rung that works
  1_exist:       does it need to exist at all? a speculative need is skipped
  2_stdlib:      the standard library does it
  3_native:      a native platform feature does it
  4_dependency:  an installed dependency does it; add nothing new
  5_one_line:    one line does it
  6_minimum:     only then, the minimum code that works
never_written:   [an interface with one implementation, an abstraction without a caller,
                  scaffolding "for later", a design essay where the diff speaks]
prefer:          deletion over addition, boring over clever
never_minimized: [input validation at trust boundaries, error handling that prevents data loss,
                  security measures, accessibility basics, features the person asked for,
                  one runnable check on non-trivial logic]
```

- Minimalism limits what is added; it never drops a guard, a validation, a test or a verification.
- Fanning out is never a license to write more; every worker climbs the same ladder.
