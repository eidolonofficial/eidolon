# FIX: SubagentStop continued finished workers without end

Date: 2026-12-01. Observed in the session that audited the guard pack. That session ran the desktop
build of Claude Code 2.1.330; the `claude` on PATH of the same machine is 2.1.206. Fixed the same day
under `docs/decisions/2026-12-01-v0.2-hooks-as-examples-and-swarm-executor.md`.

## Symptom

Workers that had finished kept being woken. The hook log of the main checkout,
`.claude/.dispatch-log.jsonl`, holds 69 SubagentStop outcome rows for four Explore workers between
05:44:54Z and 07:13:28Z on 2026-12-01: 21, 18, 23 and 7 firings, where a worker that finishes once
fires once. A row with `evidence=true` was followed by another firing of the same worker 41 times,
at a median of 67, 103 and 116 seconds for the three long-running workers. A row with
`evidence=false` was followed by another firing 24 times, at a median of 1.2 to 1.5 seconds. The
fourth worker was logged `evidence=true` once and then `evidence=false` six times, 1.1 to 1.4
seconds apart, and stopped only when the owner removed the wiring. One of the reports says in its
own words that it was sending its complete report again after every hook note.

## Cause

`hooks/subagent-stop.mjs` wrote to stdout on every firing: `{"decision":"block"}` with a reason when
the report named no evidence, and otherwise a `hookSpecificOutput.additionalContext` note meant for
the controller. On this host both continued the worker. For a row with `evidence=true` the note is
the only thing the hook wrote, and 41 such rows were each followed by another firing, so the note
did not reach the controller: it reached the worker as a new turn. A worker that then replied
without evidence was sent back, replied again, and was sent back again.

The host documentation, read at version 2.1.333, describes the same behavior, so this is how the
event works and not a fault of one build. On SubagentStop a `decision` of `block` with a `reason`
keeps the subagent running, and the reason is delivered to the subagent as its next instruction. A
`hookSpecificOutput.additionalContext` is non-error feedback that keeps the subagent running as
well (since 2.1.163). Both are delivered to the subagent, whose turn continues, and never to the
parent; for context meant for the parent the documentation points to PostToolUse on the Agent tool.
The SubagentStop input carries `stop_hook_active` and `last_assistant_message`, next to `agent_id`
and `agent_type`. A note written for the controller on this event could never have reached it.

The only limit on the send-back was the host flag `stop_hook_active`. The log does not record that
flag, so what the host sent on re-entry cannot be read from it. The loop does not depend on the
answer: with the flag set the hook wrote the note, and the note continued the worker just the same.
Nothing in the hook's own state bounded the number of times it spoke to one worker.

## Fix

A worker is sent back at most once, and the hook decides that from its own record.

- Every firing still appends one `outcome` row to the dispatch log. The row now also carries
  `sent_back`.
- The send-back is written only when all of these hold: the report names no evidence, the event
  carries an `agent_id`, `stop_hook_active` is not true, the log holds no earlier row with
  `sent_back: true` for that `agent_id`, and the row just written reads back from the log. A log
  that cannot be written or read therefore means silence, not a loop.
- On every other firing the hook writes nothing to stdout, so the host has nothing to continue on.
- The note for the controller is dropped from this event, because it reaches the worker. The
  outcome rows stay in the log for the controller to read.
- The one send-back also tells the worker to give its full report again with the evidence added.
  Only the last message of a worker reaches the controller, so a short follow-up that named the
  evidence alone would replace the report it belongs to.

This loosens the guard on purpose and in the open: a second report without evidence from the same
worker is no longer sent back. The evidence test itself is unchanged.

## Verification

- `hooks/subagent-stop.test.mjs` is new (S1 to S7). One worker gets a first event without evidence
  and five more with `stop_hook_active` true, false and absent: one send-back in total and empty
  stdout otherwise. A first report with evidence gets empty stdout. A second worker is judged on its
  own record. An event with no `agent_id` is never sent back. A log path that is a directory means
  no send-back. Six of the seven cases (S1 to S6) were red against the old hook; all seven are
  green. S1, S3, S5 and N3 pin the reason of the send-back word for word.
- N3 in `hooks/pipeline-2026-10-13.test.mjs`, M3 in `hooks/review-round3-2026-10-13.test.mjs` and H19
  in `hooks/review-2026-10-13.test.mjs` asserted the note and a send-back on every bare report. They
  now assert empty stdout and one send-back per worker, and keep their evidence assertions.
- The four logged evidence sequences were replayed through both versions of the hook, one process
  per firing, with `stop_hook_active` left out. The hook at commit 71cd118 wrote to stdout on 69 of
  69 firings: 25 send-backs and 44 notes. The fixed hook wrote on 4 of 69: one send-back per worker.
  The replay keeps the logged sequence as it is; on a live host a silent firing gives the host
  nothing to continue on, so the later firings would not happen.

Not verified: a live session. This repository no longer wires the pack for its own sessions, so the
fixed hook has not run under a host: not under the desktop build 2.1.330 that showed the defect, and
not under the 2.1.206 command line build on the same machine.

Known limit, unchanged by this fix: the evidence test reads `last_assistant_message`. The
documentation says that when a worker hands its report back through the SubagentHandback tool
(2.1.271 and later) that field holds only the closing text, so a report with evidence can still
read as bare. The cost of that is now one send-back per worker, not a loop.
