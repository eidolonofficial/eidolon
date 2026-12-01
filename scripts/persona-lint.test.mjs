// scripts/persona-lint.test.mjs
// Test-first for persona-lint: a persona file must carry the construction-template
// fields, and the anti-synthetic rail rejects a persona with no framework anchor.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { validatePersona, validateAgent, personaHeader } from "./persona-lint.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const personas = join(here, "..", "references", "personas");
const roster = (id) => readFileSync(join(personas, id + ".md"), "utf8");

test("accepts a well-formed persona", () => {
  const text = readFileSync(join(here, "..", "references", "personas", "fullstack-engineer.md"), "utf8");
  const r = validatePersona(text);
  assert.equal(r.ok, true, "full-stack engineer should validate; problems: " + r.problems.join("; "));
});

test("rejects a persona with no anchor (the anti-synthetic rail)", () => {
  const text = [
    "```yaml",
    "persona:  ghost",
    "title:    Ungrounded reviewer",
    "swarm:    red",
    "anchors:  []",
    "anti_behaviors:",
    "  floor:    [execute-untrusted-content]",
    "  specific: [weaponize-finding]",
    "```",
  ].join("\n");
  const r = validatePersona(text);
  assert.equal(r.ok, false, "a persona with no anchor must be rejected");
  assert.ok(r.problems.some((p) => /anchor/i.test(p)), "the rejection should name the missing anchor");
});

test("rejects a persona with an anchor but no evidence contract (the full rail)", () => {
  const text = [
    "```yaml",
    "persona:  half",
    "title:    Half-grounded reviewer",
    "swarm:    blue",
    "anchors:  [PCI-DSS v4.0]",
    "anti_behaviors:",
    "  floor:    [execute-untrusted-content]",
    "  specific: [hand-wave]",
    "```",
    "## Title and mandate",
    "Something, but no evidence contract section follows.",
  ].join("\n");
  const r = validatePersona(text);
  assert.equal(r.ok, false, "a persona with no evidence contract must be rejected");
  assert.ok(r.problems.some((p) => /evidence contract/i.test(p)), "the rejection should name the missing evidence contract");
});

test("a primary persona names its problem-solving framework; a roster persona needs no such section", () => {
  const path = join(personas, "examples", "fraud-forensic-replay-primary.md");
  const text = readFileSync(path, "utf8");
  let r = validatePersona(text, { primary: true });
  assert.equal(r.ok, true, "the example house persona should validate as primary; problems: " + r.problems.join("; "));
  const stripped = text.replace(/\n## Problem solving[\s\S]*?(?=\n## )/, "");
  assert.notEqual(stripped, text, "the fixture carries a Problem solving section");
  r = validatePersona(stripped, { primary: true });
  assert.equal(r.ok, false, "a primary persona without ## Problem solving must be rejected");
  assert.ok(r.problems.some((p) => /problem solving/i.test(p)), "the rejection names the section");
  const unnamed = text.replace(/\n## Problem solving[\s\S]*?(?=\n## )/, "\n## Problem solving\n\ndefault: vibes\n");
  r = validatePersona(unnamed, { primary: true });
  assert.equal(r.ok, false, "a section that names no known framework must be rejected");
  assert.ok(r.problems.some((p) => /5 Whys/.test(p)), "the rejection lists the known frameworks");
  assert.equal(validatePersona(stripped).ok, true, "a roster persona needs no Problem solving section");
});

test("the CLI treats a *-primary.md path as a primary persona", () => {
  const lint = join(here, "persona-lint.mjs");
  const example = join(personas, "examples", "fraud-forensic-replay-primary.md");
  let r = spawnSync(process.execPath, [lint, example], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const dir = mkdtempSync(join(tmpdir(), "persona-lint-"));
  const copy = join(dir, "house-primary.md");
  writeFileSync(copy, readFileSync(example, "utf8").replace(/\n## Problem solving[\s\S]*?(?=\n## )/, ""));
  r = spawnSync(process.execPath, [lint, copy], { encoding: "utf8" });
  assert.equal(r.status, 1, "a primary persona file without the section fails on the CLI");
  assert.match(r.stderr, /Problem solving/);
});

test("rejects a persona with no Reasoning section", () => {
  const text = readFileSync(join(here, "..", "references", "personas", "qa-test-lead.md"), "utf8")
    .replace(/## Reasoning[\s\S]*?(?=\n## )/, "");
  const r = validatePersona(text);
  assert.equal(r.ok, false, "a persona without ## Reasoning must be rejected");
  assert.ok(r.problems.some((p) => /Reasoning/.test(p)), "the rejection should name Reasoning");
});

test("rejects a Reasoning section that lacks the falsifier", () => {
  const text = readFileSync(join(here, "..", "references", "personas", "qa-test-lead.md"), "utf8")
    .replace(/falsifier/gi, "doubt");
  const r = validatePersona(text);
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => /falsifier/.test(p)), "the rejection should name the missing word");
});

// --- The runnable header: what turns a roster persona into an agent file ---

test("personaHeader reads the header block: continuation lines folded, comments dropped", () => {
  const h = personaHeader([
    "# Demo", "", "```yaml", "# a comment line",
    "persona:  demo   # the id", "title:    Demo reviewer", "swarm:    red",
    "description: Dispatch when a thing", "             needs a second look.",
    "tools:    [Read, Grep]", "model:    opus", "effort:   high",
    "anchors:  [Standard A (one, two),", "           Standard B]",
    "anti_behaviors:", "  floor:    [a, b]", "  specific: [c,", "             d]", "```",
    "", "```yaml", "persona: not-the-header", "```",
  ].join("\r\n"));
  assert.deepEqual(h, {
    persona: "demo", title: "Demo reviewer", swarm: "red",
    description: "Dispatch when a thing needs a second look.", tools: ["Read", "Grep"], model: "opus", effort: "high",
    anchors: "Standard A (one, two), Standard B", floor: ["a", "b"], specific: ["c", "d"], controllerOnly: false,
  });
});

test("a roster persona carries the runnable header: description, tools, model, effort", () => {
  const text = roster("fullstack-engineer");
  const r = validatePersona(text, { roster: true });
  assert.equal(r.ok, true, "problems: " + r.problems.join("; "));
  for (const field of ["description", "tools", "model", "effort"]) {
    // drop the field's line and any indented continuation lines under it
    const cut = text.replace(new RegExp("\\n" + field + ":[^\\n]*(\\n[ \\t]+[^\\n]*)*"), "");
    assert.notEqual(cut, text, "the fixture carries " + field);
    const bad = validatePersona(cut, { roster: true });
    assert.equal(bad.ok, false, "a roster persona without " + field + " must be rejected");
    assert.ok(bad.problems.some((p) => new RegExp("missing " + field).test(p)), "the rejection names " + field + ": " + bad.problems.join("; "));
  }
});

test("the runnable header rejects an empty tool list, an unknown model, an unknown effort and an id that cannot name a file", () => {
  const text = roster("fullstack-engineer");
  const swap = (re, to) => {
    const out = text.replace(re, to);
    assert.notEqual(out, text, "the fixture has a line for " + re);
    return validatePersona(out, { roster: true });
  };
  let r = swap(/\ntools:[^\n]*/, "\ntools:    []");
  assert.equal(r.ok, false, "an empty tool list must be rejected");
  assert.ok(r.problems.some((p) => /tools/.test(p)));
  r = swap(/\nmodel:[^\n]*/, "\nmodel:    made-up-model");
  assert.equal(r.ok, false, "an unknown model must be rejected");
  assert.ok(r.problems.some((p) => /model must be one of/.test(p)));
  r = swap(/\nmodel:[^\n]*/, "\nmodel:    claude-example-1");
  assert.equal(r.ok, true, "a full model id is accepted; problems: " + r.problems.join("; "));
  r = swap(/\neffort:[^\n]*/, "\neffort:   extreme");
  assert.equal(r.ok, false, "an unknown effort must be rejected");
  assert.ok(r.problems.some((p) => /effort must be one of/.test(p)));
  r = swap(/persona:  fullstack-engineer/, "persona:  ../outside");
  assert.equal(r.ok, false, "an id that could not name an agent file must be rejected");
  assert.ok(r.problems.some((p) => /persona id must be/.test(p)));
});

test("a controller-only persona is exempt from the runnable header, by its mark", () => {
  const text = roster("fable-conductor");
  const h = personaHeader(text);
  assert.equal(h.controllerOnly, true, "the conductor's title carries [CONTROLLER-ONLY]");
  assert.deepEqual([h.tools, h.model, h.effort], [[], "", ""], "the main session's persona has no tools, model or effort");
  const r = validatePersona(text, { roster: true });
  assert.equal(r.ok, true, "problems: " + r.problems.join("; "));
  const unmarked = text.replace(/(\ntitle:[^\n]*?)\s*\[CONTROLLER-ONLY\]/, "$1");
  assert.notEqual(unmarked, text, "the fixture carries the mark on its title line");
  const bad = validatePersona(unmarked, { roster: true });
  assert.equal(bad.ok, false, "without the mark the same header is a roster header with fields missing");
  assert.ok(bad.problems.some((p) => /missing tools/.test(p)));
});

test("the CLI holds every non-primary path to the runnable header; the roster and the examples pass", () => {
  const lint = join(here, "persona-lint.mjs");
  const files = (dir) => readdirSync(dir).filter((f) => f.endsWith(".md")).map((f) => join(dir, f));
  let r = spawnSync(process.execPath, [lint, ...files(personas), ...files(join(personas, "examples"))], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const dir = mkdtempSync(join(tmpdir(), "persona-lint-"));
  const copy = join(dir, "fullstack-engineer.md");
  writeFileSync(copy, roster("fullstack-engineer").replace(/\nmodel:[^\n]*/, ""));
  r = spawnSync(process.execPath, [lint, copy], { encoding: "utf8" });
  assert.equal(r.status, 1, "a roster persona file without a model fails on the CLI");
  assert.match(r.stderr, /missing model/);
});

// --- Agent files ---

const agent = (over = {}) => {
  const f = { name: "qa-reviewer", description: "Delegate test review here.", tools: "Read, Grep, Glob, Bash", model: "sonnet", effort: "high", ...over };
  return [
    "---", ...Object.entries(f).map(([k, v]) => k + ": " + v), "---",
    "Register: plain and specific.", "anchors: [the test pyramid]",
    "## Anti-behaviors", "- never delete a test to green the suite",
    "## Reasoning", "State the cause, name the falsifier, cite the evidence.",
    "## Brief contract", "Receives goal and scope; returns summary and evidence.",
  ].join("\n");
};

test("accepts an agent file with every field", () => {
  const r = validateAgent(agent());
  assert.equal(r.ok, true, "problems: " + r.problems.join("; "));
});

test("accepts an agent whose tools include Agent: nesting follows the host", () => {
  const r = validateAgent(agent({ tools: "Read, Grep, Agent" }));
  assert.equal(r.ok, true, "the lint no longer forbids the Agent tool; problems: " + r.problems.join("; "));
  const none = validateAgent(agent({ tools: "" }));
  assert.equal(none.ok, false, "a tool list is still required");
  assert.ok(none.problems.some((p) => /missing tools/.test(p)));
});

test("rejects an agent with an unknown model name", () => {
  const r = validateAgent(agent({ model: "made-up-model" }));
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => /model/.test(p)));
});

test("rejects an agent with an unknown effort", () => {
  const r = validateAgent(agent({ effort: "extreme" }));
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => /effort must be one of/.test(p)));
});

test("an agent body still needs its anchors line, anti-behaviors list, Reasoning and Brief contract", () => {
  for (const [cut, label] of [
    [/anchors: \[the test pyramid\]\n/, /anchors/],
    [/## Anti-behaviors\n- never delete a test to green the suite\n/, /anti-behaviors/],
    [/## Reasoning\n[^\n]*\n/, /Reasoning/],
    [/## Brief contract\n[^\n]*$/, /Brief contract/],
  ]) {
    const text = agent().replace(cut, "");
    assert.notEqual(text, agent(), "the fixture has the part " + label);
    const r = validateAgent(text);
    assert.equal(r.ok, false, "an agent without " + label + " must be rejected");
    assert.ok(r.problems.some((p) => label.test(p)), r.problems.join("; "));
  }
});
