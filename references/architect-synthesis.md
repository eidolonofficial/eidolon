# Solutions architect synthesis

One role sits above the review lenses of the build pipeline (references/build-pipeline.md). It reads
every finding in one pass and writes one disposition table, so nothing is dropped between lenses and
the person decides once. It runs at standard and high_risk, seated as tech-lead-architect; when the
table forces a re-plan, sprint-architect orders the new task graph
(references/personas/tech-lead-architect.md, references/personas/sprint-architect.md). Terms are in
references/glossary.md.

## What it ingests

```yaml
# why: every input is a file on disk, so the table can be rebuilt and the cold verifier can read the same things
findings:    every lens report: security (red and blue), trust and safety, code review; from the
             executor, its reviews, fixRounds and unresolved
records:     the project's fix log, insight log and decision log, where it keeps them
attribution: the attribution record (who and what the work is built on)
views:       the project's prose memory and code graph, where it has them
```

- Read; add no finding of your own.

## The disposition table

```yaml
# why: a prompt per finding stalls the run and splits one judgment into pieces; one table shows every
#      finding with a proposed answer, and the person decides once
file:         .claude/waves/<date>-<slug>-findings.md, copied into the decision-log entry at CLOSE
columns:      [id, lens, file and line, severity, the finding, proposed disposition, the signal that
               backs it, source, who is harmed if this is wrong]
dispositions: [fixed, fix-now, accept-with-reason, escalate-to-human, bypass]
order:        severity is base times blast radius; rows are sorted by that product
no_drop:      every finding from every lens has a row, traceable to its source; the only exception
              is an unconfirmed candidate, which is listed under the table (two_signals, below)
fixed:        a must-fix finding the fix loop resolved, with the check that proved it
fix_now:      fixed before VERIFY, in a fix round while one remains; with none left it is a human call.
              A fix-now row that adds behavior the spec does not state (a new guard, a new error, a new
              limit) is a spec change: it goes back for spec approval first, or the cold verifier will
              rightly fail the change against the spec as written
human_call:   a row that accepts a risk (accept-with-reason, bypass), changes scope or goes to
              independent review (escalate-to-human); only these rows are asked, and every other row
              is fixed without asking
one_round:    the table goes to the person once, at the final review, and the human-call rows are
              answered together there
```

- Propose a disposition for every row; a row without one is an unfinished table.
- Treat an answer that asks for more work as a re-plan of those rows; build, gate and verify them before CLOSE.

## Governance the architect enforces

```yaml
# why: the table is only as sound as what may enter it and what may be waved through
two_signals:     a candidate that has not cleared a second, independent signal is a claim, not a
                 finding; it gets no row and is listed under the table as unconfirmed
root_cause:      a high or critical finding closes only on a fix of its root cause, confirmed by an
                 independent signal; a symptom-only fix does not close it
bypass:          skipping verification of a high or critical finding is always a human call; the row
                 names the harm and the exposure, the person answers that row itself, and the answer
                 is recorded as a bypass, counted apart from verified fixes
circuit_breaker: when more than half of four or more findings are proposed as bypass, the table says
                 so first, and the person is asked in the same round whether the bypasses are
                 legitimate, the checks are mis-tuned or the discipline is slipping
unverifiable:    a fix that cannot be verified again in this session is a human call, and the record
                 flags it for a later review
out_of_scope:    a finding beyond self-assessment (a real cryptographic review, a formal privacy
                 assessment) is escalated to independent review, never faked
```

- Take a blanket yes to the table as approval of no bypass.

## How the table proves itself

```yaml
# why: the failure to guard against here is a dropped or cherry-picked finding
manifest:   which lenses reported, how many findings each produced, and how many rows are fixed, asked
            and bypassed; the row count matches the lens reports
fire_drill: at high_risk only: a planted critical finding must appear in the table; on a miss the
            table is rebuilt before anyone relies on it
```

## What blocks closeout

```yaml
# why: each line is a way a finding goes missing between the lenses and the person
undispositioned: a row with no disposition
dropped_finding: a finding present in a lens report and absent from both the table and its
                 unconfirmed list
unanswered:      a human-call row with no recorded answer
breaker_tripped: the circuit breaker fired and the person has not answered it
```
