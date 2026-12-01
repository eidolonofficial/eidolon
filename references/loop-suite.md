# The loop suite (bounded autonomous iteration, conductor-operated)

Long-running work gets no daemon, no watcher and no unbounded "keep going" prompt. It gets a loop
suite: one mutating command that performs exactly one bounded wave (one round of work, here one task)
per invocation, one read-only status pane, and one state file that is the loop's only memory. A
runner re-invokes the wave command; a context trim, a crash or a restart loses nothing. The conductor
(the main session) operates it. Terms are in references/glossary.md.

- Build a loop that is not a grind queue (a goal, a poll, a routine) by the rules in references/engineering-principles.md, section "2. Loops", with the guide in references/autopilot-guide.md.

## Why this shape

```yaml
# why: a loop that cannot stop was never a loop
one_wave_per_invocation: one task per invocation makes every iteration reviewable and abortable
state_on_disk:           the queue file is the single memory; every wave cold-reads it and reconciles
                         it against version-control history, trusting no remembered state
reconcile_by_evidence:   a task is done when its commit exists in history and its gate passes, never
                         because an earlier wave said so
human_gates_preserved:   work that needs human judgment (a visual confirmation, a scope decision)
                         parks at the gate; the loop never manufactures the person's signature
```

## The three artifacts

```yaml
# why: one mutating command, one read-only pane, one memory; nothing else may write loop state
grind_command:  .claude/commands/<project>-queue-grind.md   # the only mutating loop, one iteration
status_command: .claude/commands/<project>-queue-status.md  # read-only pane and stale-state cross-check
queue_state:    .claude/loop/queue.yaml                     # the loop's only memory
```

## The queue schema (the safety surface lives here, not in hooks)

```yaml
# why: the schema is the state surface; a trim, a crash or a restart loses nothing
plan:    <path>            # the only file a wave takes task bodies from
branch:  <branch>          # asserted first each wave; a mismatch halts before any mutation
status:  ready             # ready | awaiting_human | halted_red | blocked | budget_exhausted | done
halt:    null              # written by a halt after the budget step: {code, task, reason, evidence, fixlog, ts}
budget:
  max_iterations: <n>      # hard wave ceiling, stated as arithmetic that can be audited
  iterations_used: 0       # incremented before any repo-mutating work; a crashed wave still counts
  max_attempts_per_task: 2 # exhausted -> blocked, halt
  max_idle_passes: 2       # consecutive no-op invocations against a parked queue before LOOP-STOP
tasks:                     # ordered; a wave takes the first pending task and only that task
  - id: <id>
    plan_section: <name>   # the plan section this wave executes, and no other
    autonomy: full|eyes|human  # full = commit; eyes = park at the evidence for the person to confirm; human = never executed by a wave
    files: [<path>, ...]   # the mutation allowlist; any stray changed path halts the wave
    gate: [<command>, ...] # the task's verification commands
    gate_expect: <text>    # the verdict is output against expectation, never an exit code alone
    commit_msg: <text>     # byte-exact; reconcile-by-history depends on it (null = completion recorded by a person)
    status: pending        # pending | in_progress | held | done | blocked
    evidence: {}           # state-derived signals that prove done (sha, gate_tail, png), never free text
```

- Keep no lease in the queue; an in_progress task is judged by evidence (step 5), never by a clock.

## The wave contract (every grind iteration, in order, no skips)

1. Cold-read the queue and recent history. Trust no remembered state.
2. Preflight, writing nothing: a standing guard-bypass marker halts; a wrong branch halts; a dirty
   tree outside the loop's state dir (and a held task's files) halts. Preflight halts are detected
   fresh each wave and never mutate the queue.
3. Release first: a held task the person confirmed gets only its commit, with the byte-exact message
   and the landed commit verified in history, then done.
4. Parked queue: a non-ready queue burns an idle pass, reprints the halt block, and stops; at the
   idle-pass ceiling it prints LOOP-STOP so the person cancels the runner. A ready queue resets the
   idle counter.
5. Reconcile: an in_progress task left behind by an earlier wave is judged by evidence: its commit
   message searched in full history (fixed string), plus its gate. Found and green is done; missing
   burns an attempt and returns to pending, with the orphaned diff reported and never auto-reverted.
6. Completion: no pending and no in_progress task means done, or a parked queue (held or blocked
   tasks remain). Detection costs no budget.
7. Budget, then work: increment the iteration counter before the work it pays for, mark the first
   pending task in_progress, and execute only its plan section, applying specified code verbatim. A
   deviation that looks like an improvement is a hold question, not an edit.
8. Scope-check the tree against the file allowlist; a stray path halts with the tree intact.
9. Gate against gate_expect. An unexplained red burns an attempt; at the attempt ceiling, write the
   fix-log stub and halt. Never push past a red.
10. Disposition by autonomy: full commits exactly the allowlisted files and verifies that the commit
    landed; eyes captures the visual evidence, parks the task held, and sets the queue
    awaiting_human; a human task is never executed by a wave.
11. Persist by surgical delta: re-read the queue fresh, apply only this wave's own field changes, and
    read the result back. A human edit found mid-wave is preserved verbatim.
12. Print the one-line wave summary: wave n of max, task, disposition, evidence.

## Halt codes

- Map every way the loop can stop to a queue status, so a halt always has an exit and a next action.
- Write nothing on a preflight halt (wrong branch, dirty tree, standing bypass marker).
- Write the halt block on a halt after the budget step: code, task, reason, evidence, fix-log path and timestamp.

## Authority and enforcement

```yaml
# why: the loop is safe only while one accountable actor edits it
operator:        the conductor; a worker never edits the loop suite, the queue or any hook
                 (references/conductor-standard.md, section "1. What the controller does")
single_runner:   one runner per queue; a wave that finds an earlier wave's agent still running writes
                 nothing and stops
edits:           beneficial only: a change makes the loop safer or more accurate, is proven by running
                 the changed logic against the cases at stake, and is disclosed in a fix log;
                 loosening a halt to get past a live stop is forbidden
guard_interplay: the loop's state dir must be exempt or neutral in any scope or drift guard's matcher,
                 verified by running the matcher against the exact commands the wave emits (a state
                 commit that names the state dir is the classic trap)
bypass_markers:  the loop never issues a guard's user-authorization marker to itself; a standing
                 marker at preflight is a halt, because verification under a muted guard proves nothing
```

## Operator runbook (four lines)

1. Point the queue at the branch and the plan, seed the tasks, and clear the tree.
2. Start the runner against the grind command; watch the first wave land.
3. At each held park, confirm the evidence with your own eyes, then release.
4. At any terminal halt, read the status pane and follow its next action; cancel the runner when the
   queue reads done.

## How a wave does its task

```yaml
# why: a wave is a controller turn, so the conductor standard governs how its task gets built
direct_or_dispatch: a small task the wave does itself; otherwise it dispatches seated workers with
                    briefs and stays gate-runner, scope-checker and committer
                    (references/conductor-standard.md, sections "1. What the controller does" to
                    "3. Personas and briefs")
executor:           a task may run through the build executor, one run per task
                    (references/build-pipeline.md, section "Executor")
scope:              named files from the task's allowlist only; each prompt carries the task's plan
                    section and stands alone; a worker may read the plan file
fix_loop:           two rounds at most, gated again each round; a third red means the plan was wrong:
                    halt and surface it, never fix a third time
wave_verifies:      a worker's "done" is a claim the wave confirms by state before gating or committing
models:             by the tier table (references/conductor-standard.md, section "4. Model tiers")
```

## The heartbeat (optional)

```yaml
# why: a stateless wave drains a queue only when something invokes it again; a heartbeat is one way to
#      do that, and it is a signal, never a deadline
what:         an optional self-rearming wake-up, or an interval runner, that invokes the grind
              command; the operator picks the cadence
each_firing:  read state (the tree, the queue, the completion notice of any running agent), advance
              the queue one wave, re-arm
never_reaps:  a firing never stops an agent because time has passed; an agent is stopped only on
              evidence (references/conductor-standard.md, section "5. Supervise by state")
parked:       a queue parked at a human gate (awaiting_human) burns one idle pass per firing
rearm_unless: the queue reads done, the operator says stop, or the idle passes reach max_idle_passes
              (then print LOOP-STOP and the halt block; never spin)
```

## Queue hygiene

```yaml
# why: a wave spent against a dead pointer or a stale process is a wave wasted
stale_pointer: a queue that points at a dead plan or branch is a harness defect; re-seed it before
               another wave runs
idle_work:     optional read-ahead goes to the spec foundry and commits nothing
               (references/conductor-standard.md, section "7. Reading ahead (the spec foundry)")
fresh_process: a task that depends on a fresh process names a restart check as its done signal
               (references/conductor-standard.md, section "6. Done is the outcome")
```

## The cognition loop

```yaml
# why: a prompt that stands alone carries no history, so a wave would explore again what the fix log
#      already mapped; the cycle is adapted from ASI-Evolve (GAIR-NLP, arXiv 2603.29640) and ships
#      none of its code
cycle: learn, design, experiment, analyze, over what the project already keeps: its fix log
       (docs/fixes), its insight log, and its prose memory and code graph where it has them
```

### Prior at wave start

```yaml
# why: a bounded prior steers a worker; a history dump buries the task
inject: before a dispatch, the conductor puts a bounded prior of 3 to 5 hits into the brief
        (references/persona-template.md, section "Brief contract"): prose-memory hits for the task's
        domain and files where the project has a memory store, plus docs/fixes/FIX-*.md matched by
        file name and keyword
```

- Retrieve once per wave, and send the capped hits, never a history dump.

### Task-analysis record

```yaml
# why: a failure leaves a fix log and a success leaves nothing; evidence fields prove done, they do not analyze
emit:       after the wave summary (step 12), every completed task records what_worked,
            what_failed_enroute, prior_misses (injected hits that did not help) and new_priors
persist_to: the project's insight log, picked up by the memory sync where setup wired one
            (hooks/memory-sync.post-commit.sh)
```

- Emit the four-field record for every completed task, successes included.
- Feed new_priors and prior_misses back into the next prior.

### Memory-audit wave

```yaml
# why: a code graph is refreshed on every commit, but prose memory only grows, and a stale prior
#      steers a worker the wrong way
audit: an optional read-only wave, a spec-foundry variant, that checks each memory entry against the
       current code and writes MEMORY-AUDIT-<date>.md to the project's insight log, listing the
       entries to deprecate, update or promote; it also covers the self-authored skill library
       (references/skill-authoring.md)
```

- Run the audit only when the operator asks; it commits nothing, and its output is SPECULATIVE until the operator accepts it.
- Never delete a record in an audit; removal is a human decision.
