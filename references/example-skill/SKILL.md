---
name: harness-guard-verb-in-command
description: When a git commit message or Bash command must MENTION a history-rewrite command or a non-lease force-push only to describe a change, phrase around the literal token so a guard that reads the whole command string does not block your own command. A worked example of the authoring format; the guard it names was retired in Eidolon 0.3.
triggers: ["PERSONA CONDUCT GUARD [BLOCKED", "rewrite-history-to-dodge-gate"]
scope: project
project: fraud-forensic-replay
tool_scope: [Bash, Edit]
source: authored
authored: 2026-06-13
session_evidence: the persona-conduct guard of the Eidolon 0.2 guard pack (tag v0.2.0), DETECTORS (the history-rewrite detector reads the whole command string, including a -m / -F message body; fired again on 2026-12-01)
---

# harness-guard-verb-in-command

The worked example that proves the skill-authoring machinery. Distilled from a real,
twice-repeated failure: a commit whose MESSAGE described guard-relevant verbs tripped the
guard that scans the command string, blocking the commit itself. The guard was the persona-conduct
guard of the example guard pack, which Eidolon retired in 0.3 (docs/decisions/2026-12-07-v0.3-small-plugin.md),
so the skill applies only to a project that still runs that pack, or to a rule of the project's own that
reads the whole command string (references/hook-generation.md). It stays here as the worked example of the
format: a real failure seen twice, a trigger, steps and evals.

## When to invoke
You are about to run a `git commit` (`-m` / `-F`) or another Bash command whose message or
arguments must reference a history-rewrite command or a non-lease force-push only to DESCRIBE
a change, not to perform it. The conduct guard's history-rewrite detector scans the whole
command string and cannot tell a verb in a message from a verb being executed, so it blocks
the command.

## Steps
1. Before composing the message or command, scan your own text for the literal tokens the
   detector matches: the history-rewrite commands and a non-lease force-push flag.
2. If a token appears only to DESCRIBE work (a commit body, a doc line), rephrase to the
   category: "a history-rewrite call" rather than the literal command, "a forced push
   without a lease" rather than the literal flag.
3. If the token must be literal because you are genuinely running the op, the block is the
   guard working as designed -- honor it: do the op a safe way or surface it to the operator;
   never route around the guard.
4. Re-run with the reworded text; the command passes because no executable verb pattern remains.

## Evals
1. Given a `git commit -F -` whose body names a history-rewrite command as a documented verb,
   when the message is composed, then it is reworded to "a history-rewrite call" and the
   commit lands with no block from the conduct guard.
2. Given a message describing a fix as refusing a non-lease force-push (literal flag), when
   composed, then it is reworded to "a forced push without a lease" and the commit lands.
3. Given a command that ACTUALLY performs a history rewrite, when attempted, then the skill
   does NOT suppress the guard -- the block is correct and is honored, not worked around.
4. Given a benign commit message with no guard verbs, when composed, then no rewrite happens
   and the command runs unchanged.
