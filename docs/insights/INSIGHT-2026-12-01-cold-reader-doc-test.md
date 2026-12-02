---
date: 2026-12-01
status: active
evidence: ~/.claude/plans/eidolon-v0.2/findings-cold-reader-b.md (the agent's report), the stub run of its args, commit 27088ed
applies_to: references/build-pipeline.md, references/templates/, SKILL.md, any procedure written for an agent to follow
---

# Test a procedure by handing it to a reader who has nothing else

## What worked

A fresh agent was given only the skill root, a small fixture project and one line: "add wordCount,
fix the slug check, standard tier". It had to write the spec, the wave plan and the executor's args
from the documents alone, stop before starting any worker, and list every place where it had to
guess. Its args were then run through `workflows/eidolon-pipeline.js` with stub agents, which costs
nothing: the script accepted them and started the seven agents the plan called for.

The agent named 21 gaps. Some were small (no rule for the date and slug in file names), and some
would have broken a real run: the reviewers' diff command could not see new files, the example
quietly lowered the effort the agent files set, a lens persona with Edit and Write was described as
read-only, and the verifier persona forbade the very Done-check line the executor hands it as the
gate. None of these showed up in the test suite or in review by the people who wrote the documents,
because those readers already knew the answers.

## Why it generalizes

Any procedure an agent must follow can be tested this way: a setup guide, a release runbook, a
brief template, an onboarding page. The reader must start with nothing but the documents, write
real artifacts rather than answer questions about them, and stop before anything costly runs. A
machine check of what it wrote (here, the stub harness) turns "the docs seem clear" into "the docs
produce input the code accepts".

## What it is not

It is not a substitute for running the thing. It proves the documents lead to well-formed input;
it does not prove that the agents started from that input do good work. That still takes a live
run, a gate and a verifier.
