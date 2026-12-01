> How to use: fill one copy of the block below for each item of the wave plan, keep the lines in this order, and send the result as the worker's prompt. It follows `references/persona-template.md`, section "Brief contract".
> Where each line comes from: Persona, Goal, Scope and Done-check are the item's persona, goal, write_root and done_check. Plan names the plan file and the item's id. Do not touch is the item's exclusions, the plan's exclusions line and the write roots of the other items. Budget is the item's budget, or the plan's default when the item has none. Return is fixed text: send it as it stands.
> Model and effort are not lines: they are set on the dispatch itself, from the plan item. A prior of 3 to 5 notes, and an instruction such as "Write the test first and show it fail before the change", go on lines of their own before Budget. Terms are in `references/glossary.md`.

# Brief

```text
Persona: <the persona of the plan item>
Goal: <the goal of the plan item: the outcome this item makes true, in one sentence>
Plan: <the wave plan file>, item "<the item id>".
Scope: <the write root: the files or folders you may change>
Do not touch: <the item's exclusions, the plan's exclusions line, and the write roots of the other items>
Budget: <the item's budget, or the plan's default: the turns or tokens you may spend, such as 40 turns>
Return: summary (result first, under about 2,000 tokens unless the Budget line says otherwise);
  files_changed (the paths you wrote or removed); tests_written; red_then_green (true when each
  new test failed before the change and passed after it); evidence (the done-check command and the
  tail of its output, or the state you observed); not_done (what you did not do and why);
  central_claim (the one claim your report rests on, with its cause, its falsifier and its evidence).
Done-check: <the command or observation that proves the goal, and the result that counts as a pass>
```

## Notes

1. A brief stands alone, because a worker sees none of the conversation. Name the project root once as an absolute path, on a line of its own before Budget, and write every other path and command out in full or relative to it. Never write "as discussed" or "the file from before". A worker may read the plan file.
2. When agent files are not installed, nothing seats the persona by name. Put the persona text, which is the body of `agents/NAME.md` under the skill root, in place of the Persona line. Where the worker can read the skill folder, the line "Persona: NAME. First read <skill root>/agents/NAME.md and work as it says; ignore its frontmatter." takes the Persona line's place instead and does the same job in a shorter prompt.
3. A line that only says "none" is not a done-check, and neither is n/a, tbd, todo, skip or a dash. Name a command with the result you expect, or something that can be observed.
4. When a failing check that already exists is the item's red (a bug its check already reports), the worker shows that check failing before the change, lists it in tests_written as "existing: NAME", and counts it in red_then_green.
5. The Return line works on both paths (`references/build-pipeline.md`, section "Executor"). On Path A the executor forces each build report into a fixed form, and all seven fields are required: summary, files_changed, tests_written, red_then_green, evidence, not_done and central_claim. On Path B the worker answers in free text with the summary first and then the same seven names.
