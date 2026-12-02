> How to use: at SPECIFY, copy this file to `docs/spec/DATE-SLUG.md` and replace every prompt in angle brackets with the answer, taken from the interview (`references/interview.md`), recon and the project's `CLAUDE.md`. Trivial work needs no spec.
> Then delete these two lines. The person approves the filled spec before any work is planned, and a spec that changes later goes back for approval. Terms are in `references/glossary.md`.

# Spec: WORK ITEM

```yaml
# why: the wave plan, every brief and the lenses are built from these four lines
outcome_signal: <how we will know it worked: a command and its result, a screen or a count>
tier:           <standard or high_risk>, because <what it can break, expose or lose, and how hard it is to undo>
must_never:     <what this work must never do, in the person's own words; the plan's exclusions line and every brief repeat it>
risk:           <where the risk lives: data, security or auth, money, reliability, not sure; the lenses read it>

# why: a builder names the line its change satisfies, and the verifier checks the change against every line
acceptance_criteria:
  - <one thing the finished change must do, written so that it can be checked; add a line for each>

# why: the six core areas: objective, commands, structure, code style, testing strategy, boundaries
objective:        <what this is for and who uses it, in the person's own words>
commands:         <the project's build, test, lint and run commands, each written out in full>
structure:        <where the code lives, what this change touches, and where new files go>
code_style:       <the conventions to follow, and one existing file to imitate>
testing_strategy: <how each acceptance criterion is tested: the test that proves it, and where that test lives>
boundaries:
  always:         <what Claude does every time, without asking>
  ask_first:      <what needs the person's yes before it is done>
  never:          <the project's standing never-do rules>

# why: a guess written down as a fact is a defect; the build cannot close while a question stands.
#      When nothing is open, write "open_questions: none" in place of the list, without the AMBIGUOUS tag:
#      the tag marks a question that stands
open_questions:
  - AMBIGUOUS: <what is not settled: the two readings, or the fact that is missing>
```
