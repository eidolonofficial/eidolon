# Engineering principles: loops, retrieval, DAGs and graphs

The design principles behind Eidolon's pipeline, taken from Anthropic's published
engineering guidance and the Claude Code docs, each tied to the mechanism that carries it.
Sources are cited by short name: BEA (Anthropic, "Building effective agents", 2024), CE
(Anthropic, "Effective context engineering for AI agents", 2025), MAR (Anthropic, "How we
built our multi-agent research system", 2025), CR (Anthropic, "Contextual retrieval", 2024),
and CC (the Claude Code docs). The conductor (the main session, which plans, dispatches and
checks) reads this file when it designs a wave plan, a loop or a retrieval step. It adds the
engineering reasons to conductor-standard.md, leaves host behavior to
references/current-platform-contract.md, and uses the terms defined in references/glossary.md.

## 1. Workflows before agents

```yaml
# why: BEA says to find the simplest solution and add complexity only when it demonstrably helps
quote_1:        "We recommend finding the simplest solution possible, and only increasing complexity when needed."  # BEA
quote_2:        "consider adding complexity only when it demonstrably improves outcomes."  # BEA
patterns:       [prompt chaining, routing, parallelization, orchestrator-workers, evaluator-optimizer]  # BEA
```

```yaml
# why: each BEA pattern already has a carrier in Eidolon, so a task maps to a mechanism that exists
prompt_chaining:        the build pipeline: spec, plan, build, review, verify, close; each stage consumes the last stage's artifact
routing:                the CLAUDE.md skill map sends a request to the skill or command that owns it
parallelization:        waves: independent agents launch in one controller message; only a real dependency runs in order
orchestrator_workers:   the conductor dispatches workers, each seated with a persona, and merges their results (conductor-standard.md)
evaluator_optimizer:    REVIEW plus the bounded fix loop: a reviewer scores, a builder fixes, two rounds at most, and a third red re-plans
executor:               workflows/eidolon-pipeline.js runs build chains in parallel and each chain in order, then one gate, the review lenses and that fix loop; every agent it starts runs in the caller's tree
complexity_gate:        the ponytail ladder (conductor-standard.md, section "10. Minimum viable code"); climb it before adding an agent, a loop or an index
```

Rule: pick the lowest pattern that solves the task; one call with retrieval beats a chain, and a chain beats a swarm. Source: BEA. Carrier: ponytail ladder.
Rule: work directly when the task is small; fan out when parallel work, isolation or an independent check adds evidence. Source: BEA. Carrier: conductor-standard.md, section "1. What the controller does".
Rule: a new agent, loop or index needs a named failure it removes. Source: BEA. Carrier: ponytail ladder.

## 2. Loops

```yaml
# why: a loop with no evaluator, no stop condition and no budget is a runaway, not automation
evaluator_bound: every loop names the check that ends it, and the check is one Claude can run
stop_condition:  BEA: "stopping conditions (such as a maximum number of iterations)"
ground_truth:    BEA: "it's crucial for the agents to gain ground truth from the environment at each step"
human_gates:     BEA: "Agents can then pause for human feedback at checkpoints or when encountering blockers."
budget:          every loop carries a turn, time or attempt cap
checkpoints:     state is written to disk each iteration so a restart resumes instead of repeating
```

Rule: no loop without an evaluator, a stop condition and a budget. Source: BEA. Carrier: `/eidolon loop|goal|routine` (autopilot-guide.md).
Rule: each iteration reads real output (test exit, file state, git diff), never its own claim. Source: BEA. Carrier: conductor-standard.md, section "5. Supervise by state".
Rule: human gates sit at the edges of a loop: before it starts and where a decision needs a person. Source: BEA. Carrier: conductor-standard.md, section "8. Human stops at the edges".

```yaml
# why: pick the carrier (CC) by where the files live and who must be present; intervals and expiry are the host's, so read them in its docs
goal:           /goal sets a completion condition that is checked after every turn; it clears when met or impossible
goal_bound:     add "or stop after N turns" to the condition
goal_limit:     the evaluator reads only what Claude surfaced, so the condition must be demonstrable in output
loop:           /loop runs a prompt on a fixed interval or self-paced, while the session is open; Esc stops it
routine:        runs in the cloud on a schedule, an API call or a GitHub event; fresh clone, no local files, autonomous; created with /schedule
desktop_task:   runs on the machine with local files; the machine must be on
```

```yaml
# why: a grind loop works a queue one wave per run and must survive a crash, so the queue file is its only memory (references/loop-suite.md)
one_wave:       one bounded wave per invocation; the runtime re-invokes it
memory:         the queue file; every wave cold-reads it and reconciles against git history
in_progress:    a task in progress is checked by state, with no fixed lease
attempts:       two attempts per task, then re-plan; a third red gets a new plan, not a third fix
halt_codes:     every stop maps to a queue status (halted_red, blocked, budget_exhausted, awaiting_human, done) with an exit and a next action
```

Rule: grind work runs as one wave per invocation with the queue as its only memory. Source: MAR ("resume from where the agent was"). Carrier: loop-suite.md.

## 3. Retrieval

```yaml
# why: context is a finite resource, so fetch what the step needs, when it needs it
finite:         CE: "Context, therefore, must be treated as a finite resource with diminishing marginal returns."
just_in_time:   CE: agents "maintain lightweight identifiers (file paths, stored queries, web links, etc.)" and load data on demand
hybrid:         CE: "the most effective agents might employ a hybrid strategy, retrieving some data up front for speed"
small_corpus:   CR: when the knowledge base fits in the prompt, "you can just include the entire knowledge base in the prompt", with prompt caching
indexed_corpus: CR: "prepending chunk-specific explanatory context to each chunk before embedding"; contextual embeddings plus contextual BM25 cut top-20 failures by 49%; reranking cut them to 1.9%
```

Rule: default to just-in-time retrieval (grep, read, graph queries); keep paths and queries, not file bodies. Source: CE. Carrier: Claude Code search tools.
Rule: pre-retrieve up front only for a stable corpus the step always needs (CLAUDE.md, the spec). Source: CE. Carrier: session-start load.
Rule: a corpus that fits in context goes in whole, with caching; build no index. Source: CR. Carrier: ponytail rung 1.
Rule: where an index exists, use contextual chunks, BM25 and rerank. Source: CR. Carrier: mempalace, which already combines BM25 with vectors.
Rule: tag every retrieved claim EXTRACTED, INFERRED or AMBIGUOUS and carry the tag into the brief. Source: graphify audit trail. Carrier: the verification invariant in SKILL.md.
Rule: the conductor injects a bounded prior of 3 to 5 hits from mempalace and docs/fixes into each brief, not a history dump. Source: CE. Carrier: the Brief contract in persona-template.md.
Rule: keep memory fresh through the post-commit graph update and a read-only memory-audit wave. Source: CE ("regularly writes notes"). Carrier: git hook plus audit wave.

## 4. DAGs

```yaml
# why: a wave plan is a dependency graph; writing it as one makes ordering, ownership and resume explicit
plan_file:      .claude/waves/<date>-<slug>.md, started from references/templates/wave-plan.md
node:           one worker with a disjoint write root
edge:           a dependency: the later node reads the earlier node's artifact
independent:    nodes with no edge launch together in one controller message
fan_out:        MAR scales effort to the task: one agent for a simple lookup, several only where the work divides into separate responsibilities
node_brief:     MAR: "Each subagent needs an objective, an output format, guidance on the tools and sources to use, and clear task boundaries."
durability:     MAR: "we built systems that can resume from where the agent was when the errors occurred"
cost:           MAR: a multi-agent run spends many times the tokens of one chat; fan out only when the task earns it
```

Rule: write every wave plan as a DAG with disjoint write roots per node. Source: MAR. Carrier: references/templates/wave-plan.md.
Rule: size fan-out to the work, state the count before launch, and raise it only with the person's yes. Source: MAR. Carrier: wave plan.
Rule: resume from the failed node using the wave plan and git state, not from node 1. Source: MAR. Carrier: the wave plan file and git history.
Rule: a worker in its own worktree may commit to its own branch; the controller authors the commit of record. Source: conductor-standard.md, section "2. Dispatch and the wave plan". Carrier: worktree isolation.
Rule: nodes whose write roots overlap share one executor chain, in order; work that needs worktree isolation is dispatched directly and merged by the controller before any gate. Source: CC sub-agents. Carrier: the executor's chains; worktree isolation (references/current-platform-contract.md).
Rule: run the plan through workflows/eidolon-pipeline.js where the host has the Workflow tool, and by direct Agent dispatch of the same stages where it does not. Source: CC workflows. Carrier: workflows/eidolon-pipeline.js.

## 5. Graphs

```yaml
# why: a structure question answered from a graph costs a query, not a re-read of the tree
code_graph:     graphify or codebase-memory-mcp answers "what calls X", "what depends on Y", "where does Z live"
memory_graph:   mempalace wings hold per-project memory; tunnels link projects that share a fact
status:         both optional, detected at setup, advisory; the build does not block on a missing graph
audit:          graph answers carry the EXTRACTED, INFERRED or AMBIGUOUS tag; INFERRED edges are checked in source before a decision rests on them
```

Rule: ask the code graph a structure question before reading files to answer it. Source: CE (just-in-time). Carrier: graphify or codebase-memory-mcp.
Rule: link projects through mempalace tunnels, not by copying notes between repos. Source: CE (memory outside the window). Carrier: mempalace.
Rule: a missing graph degrades to grep and read, and setup continues. Source: BEA (simplest solution). Carrier: setup detection.

## 6. Context discipline

```yaml
# why: workers that return their whole transcript burn the conductor's context
worker_return:  CE: each sub-agent "returns only a condensed, distilled summary of its work"
tools:          CE: "tools should be self-contained, robust to error, and extremely clear with respect to their intended use."
notes:          CE: "the agent regularly writes notes persisted to memory outside of the context window."
host:           CC: nesting depth, agent file fields and what a SubagentStart or SubagentStop hook can do are in references/current-platform-contract.md
```

Rule: workers return a distilled summary with file paths for detail, at the size the brief sets. Source: CE. Carrier: the Brief contract in persona-template.md.
Rule: give each agent the minimum tools, with no two tools covering the same job. Source: CE. Carrier: agent frontmatter allowlist.
Rule: write run state to a file that survives compaction, never only to the conversation. Source: CE. Carrier: the wave plan file and the loop queue (references/loop-suite.md).
Rule: CLAUDE.md carries compaction instructions naming what to keep. Source: CC best-practices. Carrier: generated CLAUDE.md.
Rule: load references on demand through the skill map, not all at once. Source: CE (progressive disclosure). Carrier: references directory.
Rule: compress what a leg reads and returns with vetted local tools, and never treat compressed output as evidence. Source: references/token-economy.md. Carrier: the vetted set there.

## 7. Evaluation

```yaml
# why: judge the outcome a user would see; process graders reject valid routes
end_state:      MAR: "Instead of judging whether the agent followed a specific process, evaluate whether it achieved the correct final state."
llm_judge:      MAR: "a single LLM call with a single prompt outputting scores from 0.0-1.0 and a pass-fail grade"
verifier:       CC best-practices: give Claude a check it can run; an adversarial reviewer in a fresh subagent sees only the diff and the criteria
plan_mode:      CC: plan mode separates exploration from execution
```

Rule: grade the end state, not the route. Source: MAR. Carrier: conductor-standard.md, section "6. Done is the outcome".
Rule: each review swarm lens returns a 0 to 1 score and pass or fail, with evidence. Source: MAR. Carrier: review-swarms.md.
Rule: the verifier is a fresh agent told to refute the claim, given the diff and the criteria only. Source: CC. Carrier: cold-context VERIFY stage.
Rule: show evidence (command, output, diff); do not assert it. Source: CC best-practices. Carrier: conductor-standard.md, section "5. Supervise by state".

## Summary

| Principle | Source | Eidolon mechanism |
|---|---|---|
| Simplest pattern first, escalate on evidence | BEA | Five-pattern map and the ponytail ladder (conductor-standard.md) |
| Every loop has an evaluator, a stop and a budget | BEA, CC | `/goal`, `/loop`, routines, and the loop-suite wave contract |
| Retrieve just in time; index only when it earns it | CE, CR | grep, read and graph queries; mempalace hybrid search; bounded 3 to 5 hit prior |
| Plan waves as a DAG, resume from the failed node | MAR | `.claude/waves/<date>-<slug>.md`, git state, `workflows/eidolon-pipeline.js` |
| Workers return distilled summaries | CE, MAR | Returns sized by the Brief contract, minimal tool allowlists |
| Judge the end state with a fresh verifier | MAR, CC | REVIEW score, cold-context VERIFY, evidence shown at CLOSE |
