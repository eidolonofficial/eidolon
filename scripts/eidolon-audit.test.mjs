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

test("extractRefs finds a workflow script and an agent file, and leaves a placeholder and a path inside another folder alone", () => {
  const r = extractRefs("run workflows/eidolon-pipeline.js with agents/verifier.md; a new one is agents/NAME.md; a project keeps its own in .claude/agents/reviewer.md and docs/spec/2026-12-01-x.md");
  assert.deepEqual(r.sort(), ["agents/verifier.md", "workflows/eidolon-pipeline.js"]);
});

test("auditRepo reports the complete eidolon build as coherent", () => {
  const r = auditRepo(repo);
  assert.equal(r.ok, true, "audit problems: " + r.problems.join("; "));
});

test("auditRepo reports a missing path that a reference, an agent file or a root guide names, and does not read the persona examples", (t) => {
  const copy = mkdtempSync(join(tmpdir(), "eidolon-audit-"));
  t.after(() => rmSync(copy, { recursive: true, force: true }));
  const put = (rel, text) => { mkdirSync(dirname(join(copy, rel)), { recursive: true }); writeFileSync(join(copy, rel), text); };
  put("scripts/real.mjs", "// here\n");
  put("references/a.md", "see scripts/real.mjs and scripts/gone.mjs\n");
  put("references/deep/b.md", "see hooks/gone-guard.mjs, twice: hooks/gone-guard.mjs\n");
  put("agents/x.md", "run references/gone.md\n");
  put("README.md", "read references/a.md and hooks/missing.sh\n");
  put("CLAUDE.md", "the executor is workflows/gone.js and scripts/real.mjs\n");
  put("hooks/README.md", "seated by agents/gone-agent.md; a new file is agents/NAME.md\n");
  put("references/personas/examples/README.md", "this project runs scripts/eyes.mjs\n");
  put("notes/free.md", "a folder the audit does not read: scripts/nowhere.mjs\n");
  assert.deepEqual(auditRepo(copy).problems.sort(), [
    "CLAUDE.md references a missing file: workflows/gone.js",
    "README.md references a missing file: hooks/missing.sh",
    "agents/x.md references a missing file: references/gone.md",
    "hooks/README.md references a missing file: agents/gone-agent.md",
    "references/a.md references a missing file: scripts/gone.mjs",
    "references/deep/b.md references a missing file: hooks/gone-guard.mjs",
  ]);
});

// Since 0.3 the installer wires no hook, so a checkout with no settings file has no hook to check, with or without a hooks folder.
test("auditRepo checks no hook where no settings file wires one", (t) => {
  const copy = mkdtempSync(join(tmpdir(), "eidolon-audit-"));
  t.after(() => rmSync(copy, { recursive: true, force: true }));
  assert.deepEqual(auditRepo(copy).problems, [], "an empty folder");
  cpSync(join(repo, "hooks"), join(copy, "hooks"), { recursive: true });
  rmSync(join(copy, "hooks", "README.md")); // the guide names files of the whole repository, which this copy does not hold
  assert.deepEqual(auditRepo(copy).problems, [], "a copy that holds the hooks and no settings");
});

test("auditRepo reports a hook that a settings file wires and that does not exist", (t) => {
  const copy = mkdtempSync(join(tmpdir(), "eidolon-audit-"));
  t.after(() => rmSync(copy, { recursive: true, force: true }));
  cpSync(join(repo, "hooks"), join(copy, "hooks"), { recursive: true });
  rmSync(join(copy, "hooks", "README.md")); // the guide names files of the whole repository, which this copy does not hold
  mkdirSync(join(copy, ".claude"));
  const wire = (file) => ({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "node", args: ["${CLAUDE_PROJECT_DIR}/hooks/" + file] }] }] } });
  writeFileSync(join(copy, ".claude", "settings.json"), JSON.stringify(wire("starter-guard.mjs")));
  assert.deepEqual(auditRepo(copy).problems, []);
  writeFileSync(join(copy, ".claude", "settings.json"), JSON.stringify(wire("no-such-guard.mjs")));
  assert.deepEqual(auditRepo(copy).problems, ["settings.json wires a missing hook: hooks/no-such-guard.mjs"]);
});
