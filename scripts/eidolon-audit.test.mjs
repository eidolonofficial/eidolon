// scripts/eidolon-audit.test.mjs
// Test-first for eidolon-audit: it extracts the harness references and confirms the
// complete build is coherent (every reference resolves, every persona passes the rail,
// every wired hook exists).

import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { extractRefs, auditRepo } from "./eidolon-audit.mjs";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");

test("extractRefs finds references, hooks, and scripts paths in text", () => {
  const t = "see references/security-swarm.md and hooks/drift-guard.mjs and scripts/persona-lint.mjs here";
  const r = extractRefs(t);
  assert.ok(r.includes("references/security-swarm.md"), "should find the reference path");
  assert.ok(r.includes("hooks/drift-guard.mjs"), "should find the hook path");
  assert.ok(r.includes("scripts/persona-lint.mjs"), "should find the script path");
});

test("auditRepo reports the complete eidolon build as coherent", () => {
  const r = auditRepo(repo);
  assert.equal(r.ok, true, "audit problems: " + r.problems.join("; "));
});

// This repository wires none of its own hooks, so the wired set the audit checks is the installer's --guards plan.
test("auditRepo checks the hooks the --guards plan wires, with no settings file: a missing one is reported by name", (t) => {
  const copy = mkdtempSync(join(tmpdir(), "eidolon-audit-"));
  t.after(() => rmSync(copy, { recursive: true, force: true }));
  cpSync(join(repo, "hooks"), join(copy, "hooks"), { recursive: true });
  assert.deepEqual(auditRepo(copy).problems, [], "a copy that holds every wired hook");
  rmSync(join(copy, "hooks", "subagent-stop.mjs"));
  assert.deepEqual(auditRepo(copy).problems, ["the installer's --guards plan wires a missing hook: hooks/subagent-stop.mjs"]);
  rmSync(join(copy, "hooks"), { recursive: true });
  assert.equal(auditRepo(copy).problems.length, 6, "all six, when the hooks folder is gone");
});

test("auditRepo still reports a hook that a settings file wires and that does not exist", (t) => {
  const copy = mkdtempSync(join(tmpdir(), "eidolon-audit-"));
  t.after(() => rmSync(copy, { recursive: true, force: true }));
  cpSync(join(repo, "hooks"), join(copy, "hooks"), { recursive: true });
  mkdirSync(join(copy, ".claude"));
  const wire = (file) => ({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "node", args: ["${CLAUDE_PROJECT_DIR}/hooks/" + file] }] }] } });
  writeFileSync(join(copy, ".claude", "settings.json"), JSON.stringify(wire("guard-bash.mjs")));
  assert.deepEqual(auditRepo(copy).problems, []);
  writeFileSync(join(copy, ".claude", "settings.json"), JSON.stringify(wire("no-such-guard.mjs")));
  assert.deepEqual(auditRepo(copy).problems, ["settings.json wires a missing hook: hooks/no-such-guard.mjs"]);
});
