# FIX: live-e2e counted no agent for a review that ran in a forked task

Date: 2026-12-07

## Symptom

The three repeats of arm C in the Wave 5 series (`/code-review medium` with nothing installed, Claude Code 2.1.335)
each printed "agents the review started: 0", and entry 5 of `docs/insights/INSIGHT-2026-12-07-doctrine-ablation.md`
repeated it. Each session had in fact run its review in one subagent: its stream opens with a `task_started` event
(description `/code-review`, a general-purpose subagent, spawn depth 1), and Claude Code kept a meta file for that
subagent. It was found while cleaning up after the series, through those meta files.

## Cause

The row counted `Agent` and `Task` tool calls in the stream. On 2.1.335 `/code-review` runs its skill in a fork: the
subagent starts with no tool call, the session itself ends with 0 turns, and the stream shows the start only as a
`task_started` system event.

## Fix

`scripts/live-e2e.mjs`: the row of a review with nothing installed gives two numbers side by side, the Agent and Task
calls and the tasks started, with the description and subagent type of each task. They are not added, since an Agent
call may start a task as well. `result.json` keeps both under `native`, with the first 200 characters of each task's
prompt. For `/code-review` that head names the level of effort the review ran at, which in the series was high,
although the command passed was `/code-review medium` (entry 6 of the record).

## Verification

- A new test in `scripts/live-e2e.test.mjs`: a stream with a `task_started` event and no tool call reports "0 by the
  Agent or Task tool; tasks started: 1 (/code-review as general-purpose", and `result.json` keeps the head of the
  prompt. The test of a review with an Agent call still reports 1.
- The three kept streams of arm C, replayed through the changed code with a fake command line and the real gate: each
  MEASURED, 5 of 5, at the cost the series recorded, with one task started.
- The full suite: 313 tests, 313 pass, 0 skipped.

## What would catch it earlier

Read one kept stream of each arm from end to end before the results are written, beyond the fields the score reads.
The `task_started` event is the first line of each stream of arm C.
