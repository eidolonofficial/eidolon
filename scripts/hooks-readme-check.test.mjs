import test from "node:test";
import assert from "node:assert/strict";
import {cpSync, mkdtempSync, readFileSync, rmSync, realpathSync} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkReadme } from "./hooks-readme-check.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const readme = readFileSync(join(root, "hooks", "README.md"), "utf8");
const dropLine = (text, needle) => text.split("\n").filter((l) => !l.includes(needle)).join("\n");
// The wiring comes from the installer's --guards plan, so no test here needs this repository's .claude/settings.json.

test("a copy with no .claude/settings.json (a bundle or an installed copy) gets the whole check, the wiring included", (t) => {
  const copy = realpathSync.native(mkdtempSync(join(tmpdir(), "readme-check-")));
  t.after(() => rmSync(copy, { recursive: true, force: true }));
  cpSync(join(root, "hooks"), join(copy, "hooks"), { recursive: true });
  assert.deepEqual(checkReadme(copy, readme), []);
  const problems = checkReadme(copy, dropLine(readme, "| SubagentStop |"));
  assert.ok(problems.some((p) => p.startsWith("wiring:") && p.includes("SubagentStop")), problems.join("\n"));
});

test("the committed README matches the code", () => {
  assert.deepEqual(checkReadme(root, readme), []);
});

test("a README with one evaluator row removed fails and names the evaluator", () => {
  const problems = checkReadme(root, dropLine(readme, "| `evalWavePlan` |"));
  assert.ok(problems.some((p) => p.includes("evalWavePlan")), problems.join("\n"));
});

test("a README with one wiring row removed fails", () => {
  const problems = checkReadme(root, dropLine(readme, "| SubagentStop |"));
  assert.ok(problems.some((p) => p.startsWith("wiring:") && p.includes("SubagentStop")), problems.join("\n"));
});

test("a wiring row in this repository's old form, hooks/FILE in place of the installed path, fails both ways", () => {
  const old = readme.split("\n").map((l) => (l.startsWith("| PreToolUse | Bash") ? l.replace(".claude/skills/eidolon/hooks/guard-bash.mjs", "hooks/guard-bash.mjs") : l)).join("\n");
  assert.notEqual(old, readme, "the wiring table names the installed path");
  const problems = checkReadme(root, old);
  assert.ok(problems.some((p) => p.startsWith("wiring: README lists") && p.includes("| hooks/guard-bash.mjs") && p.includes("does not wire")), problems.join("\n"));
  assert.ok(problems.some((p) => p.startsWith("wiring: README is missing") && p.includes(".claude/skills/eidolon/hooks/guard-bash.mjs")), problems.join("\n"));
});

test("an example entry that is not what --guards writes fails: another timeout, no onFailure, or no entry at all", () => {
  const section = readme.slice(readme.indexOf("## Wiring"), readme.indexOf("## Evaluators"));
  for (const [label, changed] of [
    ["timeout 10", section.replace('"timeout": 20', '"timeout": 10')],
    ["no onFailure", section.replace(/,\s*"onFailure": "block"/, "")],
    ["no json block", section.replace("```json", "```text")],
  ]) {
    assert.notEqual(changed, section, label + ": the mutation applies");
    const problems = checkReadme(root, readme.replace(section, () => changed));
    assert.ok(problems.some((p) => p.startsWith("wiring:") && p.includes("example entry")), label + ": " + problems.join("\n"));
  }
});

test("a README with a hook file row removed fails", () => {
  const problems = checkReadme(root, dropLine(readme, "| mempalace-orient.mjs |"));
  assert.ok(problems.some((p) => p.includes("mempalace-orient.mjs")), problems.join("\n"));
});

test("the starter guard has a row as a template, and the check fails without it", () => {
  const problems = checkReadme(root, dropLine(readme, "| starter-guard.mjs |"));
  assert.ok(problems.some((p) => p.includes("starter-guard.mjs")), problems.join("\n"));
});

test("two evaluator rows in the wrong order fail", () => {
  const lines = readme.split("\n");
  const a = lines.findIndex((l) => l.includes("| `evalVerification` |"));
  [lines[a], lines[a + 1]] = [lines[a + 1], lines[a]];
  const problems = checkReadme(root, lines.join("\n"));
  assert.ok(problems.some((p) => p.includes("order differs")), problems.join("\n"));
});

test("a README containing an em dash or an en dash fails", () => {
  for (const code of [0x2014, 0x2013]) {
    const problems = checkReadme(root, readme + "\nA note " + String.fromCharCode(code) + " here.\n");
    assert.ok(problems.some((p) => p.includes("em or en dash")), problems.join("\n"));
  }
});

test("a wiring row without the --project arg fails", () => {
  const stripped = readme.split("\n").map((l) => (l.startsWith("| SubagentStop |") ? l.replace(/--project \$\{CLAUDE_PROJECT_DIR\}/, "") : l)).join("\n");
  const problems = checkReadme(root, stripped);
  assert.ok(problems.some((p) => p.includes("lacks the --project arg") && p.includes("SubagentStop")), problems.join("\n"));
});

test('a README with no "What asks" heading fails', () => {
  const problems = checkReadme(root, readme.replace(/^## What asks$/m, "## Questions"));
  assert.ok(problems.some((p) => p.includes("What asks")), problems.join("\n"));
});

// The table of conditional skips is counted against the test files: one row per place where a test can be skipped.
test("a test that can be skipped and has no row in the table of conditional skips fails, and names the file", () => {
  const problems = checkReadme(root, dropLine(readme, "| `hooks/pipeline-2026-10-13.test.mjs` |"));
  assert.ok(problems.some((p) => p.startsWith("skips: hooks/pipeline-2026-10-13.test.mjs has 1") && p.includes("lists 0")), problems.join("\n"));
});

test("a row in the table of conditional skips for a file that skips nothing, or that is not a test file, fails", () => {
  const lines = readme.split("\n");
  const at = lines.findIndex((l) => l.startsWith("| `hooks/pipeline-2026-10-13.test.mjs` |"));
  assert.ok(at > 0, "the table has a row for N7");
  for (const [file, expected] of [["hooks/hooks.test.mjs", "skips: hooks/hooks.test.mjs has 0"], ["hooks/no-such.test.mjs", "skips: README lists hooks/no-such.test.mjs"]]) {
    const extra = lines.toSpliced(at, 0, "| `" + file + "` | a test | never | none |").join("\n");
    const problems = checkReadme(root, extra);
    assert.ok(problems.some((p) => p.startsWith(expected)), file + ": " + problems.join("\n"));
  }
});
