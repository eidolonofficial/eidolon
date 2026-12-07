# Build pipeline (spec-driven mode)

The line from a work item to a committed change. SKILL.md routes here when the person asks for work
to be built, changed or fixed. The controller (the main session, also called the conductor) runs it
under references/conductor-standard.md. A lens is one review persona checking the change for one kind
of problem; the gate is the project's own check commands. Other terms are in references/glossary.md.

```
  work item
    ->  SPECIFY     recon, the interview, the tier                        ->  the spec
        [stop: spec approval, at standard and high_risk]
    ->  PLAN        inventory, work items, agent count                    ->  the wave plan
        [stop: plan approval, at high_risk]
    ->  BUILD       chains in parallel, steps in order, a test first      \
    ->  GATE        the project's own check commands                       |  the executor,
    ->  REVIEW      the tier's lenses, in parallel       ->  findings      |  Path A or Path B
    ->  FIX         at most two rounds; a third red re-plans              /
    ->  SYNTHESIZE  one disposition table of every finding
    ->  VERIFY      cold-context: a rubric and a second signal            ->  PASS | red
        [stop: the final review, at standard and high_risk]
    ->  SHIP        only when the change deploys; the deploy is a consent moment
    ->  CLOSE       commit of record, decision-log entry, memory sync
```

## The load-bearing rules

```yaml
# why: these hold on either executor path; everything else is detail on top of them
cold_context: VERIFY is a fresh agent, seated as verifier, that is given only the diff, the spec and
              the rubric; it cannot inherit the build's reasoning and re-derives PASS or red itself
fix_loop:     two rounds at most for one plan, counted across the gate, the lenses and VERIFY; a third
              red means the plan was wrong: take the failing part back through PLAN, never fix a third
              time; a re-plan that also ends red ends the build red, its open findings go to the
              person, and nothing ships
commits:      the commit of record is made at CLOSE by the controller, after it has merged any worker
              branch and run the gate itself (references/conductor-standard.md, section "2. Dispatch
              and the wave plan"); the pre-run commit hash is stated at the start as the rollback point
parallel:     independent work items run in parallel, and only a true dependency runs in order
findings:     one table and one decision round (references/architect-synthesis.md, section "The
              disposition table")
```

```yaml
# why: a build's state lives in files, so a resumed session, a reviewer and the cold verifier read the same thing
spec:      docs/spec/<date>-<slug>.md, filled from references/templates/spec.md
wave_plan: .claude/waves/<date>-<slug>.md, filled from references/templates/wave-plan.md
findings:  .claude/waves/<date>-<slug>-findings.md, the disposition table
packet:    .claude/waves/<date>-<slug>-packet/, assembled by scripts/verify-packet.mjs; the verifier
           reads only this folder and writes no file: it returns the verdict, and the controller
           saves it there as verdict.md
record:    docs/decisions/<date>-<slug>.md, written at CLOSE: what was built, the table with the
           person's answers, the verdict, the rollback point
args:      .claude/waves/<date>-<slug>-args.json, the executor's args object, saved before the run
           so it can be checked and run again
date_slug: <date> is the day the build starts, as YYYY-MM-DD; <slug> is two to four lowercase words
           from the work item, joined by hyphens, and the same in every file of one build
skill_root: the folder this skill was loaded from; references/, scripts/, workflows/, agents/ and
           hooks/ paths resolve from it, and the six paths above are in the project
```

## Tiers and human stops

```yaml
# why: scale the pipeline to the risk of the change, so the cure does not become its own drift; a person
#      decides best before work starts and when the whole result is in front of them
picked_by: risk, never file count: what the change can break, expose or lose, and how hard it is to undo
trivial:
  when:    low risk and easy to undo: nothing that touches auth, payments, personal data, a public
           surface, a migration or a guard
  runs:    the outcome signal named in one line; BUILD by the controller directly or by one worker;
           GATE; one code-review pass when behavior changed; CLOSE
  lenses:  [qa-test-lead]
  stops:   none; the closing report says what was done and how to undo it
standard:
  when:    a feature or a change to a surface, with none of the high_risk marks
  runs:    every stage
  lenses:  [security-red, security-blue, trust-safety-architect, qa-test-lead]
  stops:   spec approval; one final review before the commit of record
high_risk:
  when:    auth, payments, personal data, a public surface, a migration, a guard, or anything hard to undo
  runs:    every stage, plus the fire drills (references/review-swarms.md, section "The lens verdict")
           and the citation re-fetch (references/security-swarm.md); the plan may send VERIFY to a
           separate session (references/cross-session.md)
  lenses:  the standard four, with security-red once per attack surface the plan names, and any hired expert
  stops:   spec approval; plan approval (the wave plan with its agent count, and any expert hire);
           the final review
final_review:    shown together: what changed, the disposition table, the VERIFY verdict and any visual
                 or runtime evidence (a screenshot proves a render happened, not that it is right); the
                 rows that need a human call are asked in this one round
also_asked:      a consent moment, at any tier, and a rise in the agent count; neither is a tier stop
                 (references/conductor-standard.md, section "8. Human stops at the edges")
repeats:         a stop repeats when what it approved changes: a changed spec, or at high_risk a re-plan
```

- State the tier and the reason before building; between two tiers, take the higher.
- Follow a tier the person names; when it is lower than the risk reading, say so once in the spec.
- Raise the tier as soon as the work shows more risk than was assumed.
- Make no other stop.

## Executor

```yaml
# why: BUILD, GATE, REVIEW and FIX are the same stages on either path; the script runs them with no controller
#      turn between agents, and direct dispatch runs them for trivial work and for a round that falls after the script
script:   workflows/eidolon-pipeline.js, a Workflow script (references/current-platform-contract.md,
          section "Workflow scripts")
stages:   every chain at once and the steps of one chain in order (a chain is an ordered list of work
          items); then one gate; then every lens at once; then the fix loop: fix, gate again, a
          separate agent checks the fixes, at most twice
path_a:   the main session calls the Workflow tool with args set to the object from "Dispatch
          assembly" (an object, not a JSON string; saved first as the args file), and names the
          script by the saved name eidolon-pipeline where it sits in a workflows folder the host reads
          (eidolon:eidolon-pipeline from the plugin), or by scriptPath set to
          workflows/eidolon-pipeline.js under the skill root
path_b:   the same stages by direct Agent dispatch, with the same prompts: one message starts the first
          step of every chain, and each later step follows its predecessor's completion notice; the
          controller runs the gate itself; one message starts every lens; a fix round is one fixer
          under fixFence, the gate again, and a fresh reviewer, seated as verifier, on the fixed findings
choose:   Path A at standard and high_risk; Path B at trivial. Path A needs the Workflow tool (Claude Code
          2.1.154 or newer): where the tool is missing or refuses to start, say so and stop. A standard or
          high_risk build is not run by direct dispatch in its place
one_tree: the script has no worktree option: every agent it starts works in the caller tree, so chains
          have disjoint write roots and items that overlap share one chain in order; work that needs
          worktree isolation is dispatched directly and merged by the controller before any gate, and
          its brief says how the work comes back, because a worktree copy starts from the default
          branch (references/current-platform-contract.md, section "Subagents at run time")
no_pause: a run cannot stop for a person; a consent moment that falls inside it is asked before it starts
returns:  { build, finalGate, reviews, mustFixCount, fixRounds, unresolved, errors, status }, where status is
          GREEN or RED-SURFACE-TO-CONTROLLER; a lens that returned no report is missing from reviews, and
          errors names an agent that threw. Each fixRounds entry holds the round's stillOpen, only the
          must-fix findings the checker kept open, and otherFindings, the should-fix and note findings
          it returned, which are logged and do not hold the run RED
after:    the script stops after the fix loop; the controller dispatches SYNTHESIZE (the architect) and
          VERIFY (the verifier) itself
```

- Treat the return as a claim: read the tree and the diff against the plan's write roots, and run the gate yourself, before trusting GREEN.
- Compare reviews with the lenses you passed; run a missing lens again, or say that it did not review the change.
- Read each fixRounds entry's otherFindings: a should-fix or note the fix checker left goes into the disposition table like any lens finding.
- On RED-SURFACE-TO-CONTROLLER, check each unresolved item by state. Run a stopped chain or a gate with no report again; what two fix rounds left open is the third red, so re-plan it.
- Run a fix round that falls after the script has returned (a fix-now row, a red VERIFY) by direct dispatch, as on Path B.
- After either path: SYNTHESIZE, run the cold-context VERIFY, hold the final review, then CLOSE.

## Dispatch assembly

```yaml
# why: a worker sees none of the conversation, so everything it needs is assembled into its prompt, the
#      same way every time; Path B sends the same prompts, one Agent call each
buildChains:   one chain for each group of work items that share a write root or depend on one another,
               in dependency order; every other item is a chain of its own
step:
  key:         the item's id in the wave plan
  prompt:      references/templates/brief.md filled from the plan item: its goal, the files in scope (the
               write root), its exclusions with the plan's exclusions line and the write roots of the
               other items, its budget (or the plan's default), the plan file and the item's id, and a
               line that starts "Done-check:"; it stands alone: it names the project root once as an
               absolute path, and writes every other path and command out in full or relative to it.
               In parallel chains the done-check runs the item's own tests (one file or a filter),
               because the shared suite stays red until every chain is done; the gate runs it whole
  returns:     the script's build report has exactly the brief's returns, and all seven are required:
               summary, files_changed, tests_written, red_then_green, evidence, not_done, central_claim
  agentType:   the roster agent's name when agent files are installed: NAME for a copy in the project's
               .claude/agents/, eidolon:NAME when Eidolon runs as a plugin; with neither, leave it out
               and let the persona text (persona_text below) take the place of the brief's Persona line
  model, effort: the plan item's values, set on every step, lens and seat; they come from the
               persona's agent file, and the plan may lower them, never raise them, and says so
               (references/conductor-standard.md, section "4. Model tiers"). The script's own default,
               high for a security lens with no effort, is only a fallback
lenses:        one lens for each review persona of the tier ("Tiers and human stops")
lens:
  key:         a short name, unique in the run: security, defense, trust-safety, code-review
  focus:       what this lens checks in this change, composed from its "What blocks closeout" list in
               references/review-swarms.md (for the two security lenses, the red checklists or the
               blue rubric and "The anti-handwave gates" in references/security-swarm.md), and from
               the spec's risk answer and acceptance criteria; a concern outside the
               spec is a note, never must-fix. With no agent type, focus opens with the persona text;
               the script puts reviewContext in front of it
  agentType, model, effort: as for a step
  read_only:   a lens changes nothing. The host enforces it only for a lens seated by an agent type
               whose file has no Edit or Write tool (security-red, trust-safety-architect,
               qa-test-lead); security-blue's file keeps Edit and Write for its fixer role, and a lens
               with no agent type has every tool, so for those the prompt alone holds it
gatePrompt:    the project's gate commands in order, copied from the project CLAUDE.md (where it names
               none, the items' done-checks); "run each, change nothing, fix nothing"; and the report to
               return: { pass, summary, failing, output_tail }
reviewContext: the read-only reviewer preamble every lens shares, which the fix checker also runs
               under: change nothing; the spec path; how to see the change ("git status --short" and
               "git diff" with the pre-run commit hash, then read every untracked file it lists,
               because workers neither stage nor commit, so a new file is in no diff; the verify
               packet does the same); the evidence a finding needs (file and line, command and output); that
               must-fix means the change may not close with it open; and that verdict carries pass or
               fail, the coverage score and what was not run
fixFence:      the builder fence, reused for fixers: the plan's write roots, the exclusions, and the
               standing limits: no commit, no dispatch, and what the person said the work must never do
seats:         optional { gate?, fixer?, checker? }, each { agentType?, model?, effort?, persona? }; the
               script starts these agents itself, so seats is how they get a persona, a model and an
               effort. It applies to every gate run (the first and one after each fix), to the fixer and
               to the fix checker. A seat's persona is text the script puts in front of that seat's
               prompt and no other
seats_installed: with agent files installed, seat the gate and the checker as verifier and the fixer as
               the plan's builder persona (fullstack-engineer when the items use more than one builder
               persona), by agentType; gatePrompt, reviewContext and fixFence then carry no persona text
seats_absent:  with no agent files, give each seat its persona text in seats.NAME.persona: the
               verifier's for the gate and the checker, the builder's for the fixer. Keep reviewContext
               free of any persona, because the script puts it in front of every lens
persona_text:  the body of agents/NAME.md under the skill root; where the worker can read that folder,
               a line in its place does the same job and keeps the prompt short: "Persona: NAME. First
               read <skill root>/agents/NAME.md and work as it says; ignore its frontmatter."
done_checks:   gatePrompt, reviewContext and fixFence each carry a line that starts "Done-check:", as
               every brief does; it names what that prompt's own report must hold, never an item's
               done-check. The script appends the lens focus or the fix items after reviewContext and
               fixFence, so there the line is not the last one
maxFixRounds:  leave it out; the default is two and the script allows no more
count:         at standard and high_risk, steps + 1 gate + lenses + 1 architect (SYNTHESIZE) + 1 verifier
               (VERIFY), and at most 3 more per fix round (a fixer, the gate, a checker); a fire drill or
               a research leg adds a term of its own (references/templates/wave-plan.md)
```

```yaml
# why: one small standard-tier plan turned into args; agent files are copied into the project, so seats are agent types
plan:   .claude/waves/2026-12-01-rate-limit.md   # spec docs/spec/2026-12-01-rate-limit.md; pre-run commit a1b2c3d; CLAUDE.md gate: npm test, npm run lint; project root /work/shop
exclusions: config/    # the plan's exclusions line; every brief repeats it
budget:     40 turns   # the plan's default, for an item with no budget of its own
items:     # each item's tests live inside its write root; wire-api and banner lower effort from high (small changes), and the plan says so
  - {id: limiter,  goal: "a client over the limit gets a 429 with a Retry-After header", write_root: src/limit/, exclusions: "the auth middleware", depends_on: none, persona: backend-data-engineer, model: sonnet, effort: high, done_check: "npm test -- limit exits 0"}
  - {id: wire-api, goal: "every public route passes through the limiter", write_root: src/api/, exclusions: "the response bodies of the routes", depends_on: limiter, persona: backend-data-engineer, model: sonnet, effort: medium, done_check: "npm test -- api exits 0"}
  - {id: banner,   goal: "a limited user sees a plain message and the wait time", write_root: src/ui/, exclusions: "the global stylesheet", depends_on: none, persona: frontend-engineer, model: sonnet, effort: medium, budget: 30 turns, done_check: "npm test -- banner exits 0"}
args:
  buildChains:
    - - key: limiter
        agentType: backend-data-engineer
        model: sonnet
        effort: high
        prompt: |
          Persona: backend-data-engineer
          Goal: a client over the limit gets a 429 with a Retry-After header.
          Plan: .claude/waves/2026-12-01-rate-limit.md, item "limiter".
          Scope: src/limit/, which holds the code and its tests.
          Do not touch: the auth middleware, config/, src/api/, src/ui/.
          Project root: /work/shop; every path here is relative to it.
          Write the test first and show it fail before the change.
          Budget: 40 turns.
          Return: summary (result first, under about 2,000 tokens unless the Budget line says otherwise);
            files_changed (the paths you wrote or removed); tests_written; red_then_green (true when each
            new test failed before the change and passed after it); evidence (the done-check command and
            the tail of its output, or the state you observed); not_done (what you did not do and why);
            central_claim (the one claim your report rests on, with its cause, its falsifier and its evidence).
          Done-check: npm test -- limit exits 0
      - {key: wire-api, agentType: backend-data-engineer, model: sonnet, effort: medium, prompt: "<the brief for wire-api>"}
    - - {key: banner, agentType: frontend-engineer, model: sonnet, effort: medium, prompt: "<the brief for banner, with Budget: 30 turns>"}
  gatePrompt: "In /work/shop, run in order: npm test; npm run lint. Change nothing and fix nothing. Pass means each summary shows 0 failures and at least as many tests as at a1b2c3d. Report { pass, summary, failing, output_tail }.\nDone-check: both commands ran and the tail of their output is in the report."
  reviewContext: "Read-only review; change nothing. Project root: /work/shop. Spec: docs/spec/2026-12-01-rate-limit.md. The change: run git status --short and git diff a1b2c3d, then read every untracked file git status lists. Every finding needs file and line and the output that shows it. must-fix means the change may not close with it open. Put pass or fail, your coverage score and what you did not run in verdict.\nDone-check: a verdict and every finding with its evidence are returned."
  lenses:
    - {key: security,     agentType: security-red,           model: opus,   effort: xhigh, focus: "<the attack checks for the limiter and the api route>"}
    - {key: defense,      agentType: security-blue,          model: opus,   effort: high,  focus: "Change nothing; this is a review. <the defender rubric for the same surface>"}
    - {key: trust-safety, agentType: trust-safety-architect, model: opus,   effort: high,  focus: "<privacy and accessibility checks for the banner and the logs>"}
    - {key: code-review,  agentType: qa-test-lead,           model: opus,   effort: high,  focus: "<whether the suite guards the new behavior>"}
  fixFence: "In /work/shop, write only under src/limit/, src/api/ and src/ui/. Do not commit. Do not dispatch. Never touch config/.\nDone-check: npm test and npm run lint exit 0."
  seats:
    gate:    {agentType: verifier,           model: opus,   effort: xhigh}
    fixer:   {agentType: fullstack-engineer, model: sonnet, effort: high}
    checker: {agentType: verifier,           model: opus,   effort: xhigh}
count:  3 steps + 1 gate + 4 lenses + 1 architect + 1 verifier = 10 agent runs, and at most 2 x 3 = 6 more in the fix loop; the executor starts the first 8, and the controller starts the architect and the verifier
```

## Where each rule lives

```yaml
# why: each rule lives in one file; this says where, so the pipeline never restates it
controller:   references/conductor-standard.md: delegation, the wave plan, personas and briefs, model
              tiers, supervision by state, done as the outcome, human stops, the uncertainty ladder
personas:     references/persona-template.md: the construction template, the destructive floor,
              "Reasoning" and "Brief contract"; references/personas/ is the roster, agents/ its runnable files
builders:     references/review-swarms.md: the engineering swarm, the lens verdict, the code-review,
              trust-and-safety and ship swarms
security:     references/security-swarm.md: the red and blue method and its gates
findings:     references/architect-synthesis.md: the disposition table and the rules for what enters it
isolation:    references/cross-session.md: VERIFY in a separate session
queues:       references/loop-suite.md: a queue of work items ground one wave per run
hiring:       references/find-skills-reach.md, section "Hiring an expert persona"
host:         references/current-platform-contract.md: what the host does; it wins over a dated claim here
rules:        references/hook-generation.md: a project's own rules and the isolation advice; hooks/README.md:
              the template hooks, defense in depth and never a sandbox
policy:       references/security-policy.md and references/antibehavior-catalog.md
teaching:     references/explain-mode.md: plain-language explanation at any stage on request
history:      under the skill root, docs/spec/2026-06-08-eidolon-swarm-retrofit-design.md is the original
              design; docs/decisions/2026-12-01-v0.2-hooks-as-examples-and-swarm-executor.md records
              what 0.2 changed in it, and docs/decisions/2026-12-07-v0.3-small-plugin.md what 0.3 removed;
              the newer record wins where they differ
```

## What you must do in build mode

1. State the mode, the tier and the reason, and the pre-run commit hash as the rollback point.
2. SPECIFY (standard, high_risk): reuse setup's recon when this session ran it, or take the same
   read-only look (references/setup-workflow.md, "Stage 1 - Recon"); ask only the SPECIFY questions in
   references/interview.md that the request leaves open, write the spec from its template, and stop for
   spec approval. At trivial, name the outcome signal in one line and go on.
3. PLAN (standard, high_risk): take the read-only inventory and write the wave plan
   (references/conductor-standard.md, section "2. Dispatch and the wave plan"). Where recon names a
   gap no roster persona anchors, hire an expert and name it in the plan (the same file, section
   "3. Personas and briefs"). At high_risk, stop for plan approval.
4. BUILD, GATE, REVIEW, FIX: assemble the prompts ("Dispatch assembly") and run them on Path A or
   Path B ("Executor"). Every builder writes its test first and shows it fail before the change
   (references/review-swarms.md, section "Engineering swarm"); where a failing check already reports
   the bug, that check is the red. A new idea is noted for a later work
   item, never added to the live diff. At trivial, the controller may build directly. At high_risk,
   run the lenses' fire drills first.
5. Check the result by state: the diff against the plan's write roots, the gate run by you, and the
   outcome signal observed (references/conductor-standard.md, sections "5. Supervise by state" and
   "6. Done is the outcome").
6. SYNTHESIZE (standard, high_risk): dispatch the architect to build the disposition table
   (references/architect-synthesis.md), and fix its fix-now rows while a fix round remains.
7. VERIFY (standard, high_risk): assemble the packet (references/cross-session.md, section "The verify
   packet"), dispatch a fresh verifier that is given only the packet, and save the verdict it
   returns beside the packet as verdict.md; the verifier writes no file. A red verdict spends a fix
   round; a third red re-plans.
8. Final review (standard, high_risk): show the result, the table, the verdict and the evidence
   together, and ask the rows that need a human call in one round.
9. SHIP, when the change deploys: run the ship swarm (references/review-swarms.md, section "Ship and
   upload swarm"). The deploy is a consent moment and the person approves it.
10. CLOSE: merge any worker branches, run the gate yourself, write the decision-log entry, author the
    commit of record with it, and let the memory sync run where setup wired one. Say what was done
    and how to undo it.

- Do not declare done while a finding is unverified or an AMBIGUOUS item stands.
