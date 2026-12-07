// scripts/eidolon-audit.test.mjs
// Test-first for eidolon-audit: it extracts the harness references and confirms the
// complete build is coherent (every reference resolves, every persona passes the rail,
// every hook that a settings file wires exists).

import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { extractRefs, auditRepo } from "./eidolon-audit.mjs";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");

test("extractRefs finds references, hooks, and scripts paths in text", () => {
  const t = "see references/security-swarm.md and hooks/starter-guard.mjs and scripts/persona-lint.mjs here";
  const r = extractRefs(t);
  assert.ok(r.includes("references/security-swarm.md"), "should find the reference path");
  assert.ok(r.includes("hooks/starter-guard.mjs"), "should find the hook path");
  assert.ok(r.includes("scripts/persona-lint.mjs"), "should find the script path");
});

test("auditRepo reports the complete eidolon build as coherent", () => {
  const r = auditRepo(repo);
  assert.equal(r.ok, true, "audit problems: " + r.problems.join("; "));
});

// Since 0.3 the installer wires no hook, so a checkout with no settings file has no hook to check, with or without a hooks folder.
test("auditRepo checks no hook where no settings file wires one", (t) => {
  const copy = mkdtempSync(join(tmpdir(), "eidolon-audit-"));
  t.after(() => rmSync(copy, { recursive: true, force: true }));
  assert.deepEqual(auditRepo(copy).problems, [], "an empty folder");
  cpSync(join(repo, "hooks"), join(copy, "hooks"), { recursive: true });
  assert.deepEqual(auditRepo(copy).problems, [], "a copy that holds the hooks and no settings");
});

test("auditRepo reports a hook that a settings file wires and that does not exist", (t) => {
  const copy = mkdtempSync(join(tmpdir(), "eidolon-audit-"));
  t.after(() => rmSync(copy, { recursive: true, force: true }));
  cpSync(join(repo, "hooks"), join(copy, "hooks"), { recursive: true });
  mkdirSync(join(copy, ".claude"));
  const wire = (file) => ({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "node", args: ["${CLAUDE_PROJECT_DIR}/hooks/" + file] }] }] } });
  writeFileSync(join(copy, ".claude", "settings.json"), JSON.stringify(wire("starter-guard.mjs")));
  assert.deepEqual(auditRepo(copy).problems, []);
  writeFileSync(join(copy, ".claude", "settings.json"), JSON.stringify(wire("no-such-guard.mjs")));
  assert.deepEqual(auditRepo(copy).problems, ["settings.json wires a missing hook: hooks/no-such-guard.mjs"]);
});
