// hooks/template-hooks.test.mjs
//
// Tests for the template hooks: session-save, session-restore, seat-surface and the orient hooks. Each hook is run the
// way Claude Code runs it, as a child process with the hook JSON on stdin, in a throwaway folder.
// The session cases and the two repository checks come from hooks/hooks.test.mjs and hooks/pipeline-2026-10-13.test.mjs,
// which left with the guard pack in 0.3. The seat-surface cases are new: its text no longer says that a hook enforces the seat.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HOOKS = dirname(fileURLToPath(import.meta.url));
const REPO = dirname(HOOKS);

function run(hook, payload) {
  return spawnSync(process.execPath, [join(HOOKS, hook)], { input: typeof payload === "string" ? payload : JSON.stringify(payload), encoding: "utf8", timeout: 30000 });
}
const allowed = (r) => assert.equal(r.status, 0, "expected exit 0, got " + r.status + "\nstderr: " + r.stderr);
const silent = (r) => { allowed(r); assert.equal(r.stdout, ""); };
function tmp(t) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "eidolon-hooks-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const put = (dir, rel, text) => { mkdirSync(dirname(join(dir, rel)), { recursive: true }); writeFileSync(join(dir, rel), text); };
function gitRepo(t) {
  const dir = tmp(t);
  const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
  git("init", "-q");
  git("config", "user.email", "test@example.invalid");
  git("config", "user.name", "Hook Test");
  git("config", "commit.gpgsign", "false"); // a host-level signing setup must not fail the seed commits
  return { dir, git };
}

// --------------------------------------------------- session save / restore

test("session-save: writes the snapshot even when .claude does not exist yet (regression)", (t) => {
  const dir = tmp(t);
  allowed(run("session-save.mjs", { cwd: dir, trigger: "auto" }));
  const state = JSON.parse(readFileSync(join(dir, ".claude", ".session-state"), "utf8"));
  assert.match(state.saved_before, /PreCompact, auto/);
  assert.equal(state.cwd, dir);
});

test("session-restore: replays the saved note as SessionStart context; silent when there is none", (t) => {
  const dir = tmp(t);
  silent(run("session-restore.mjs", { cwd: dir }));
  put(dir, ".claude/.session-state", '{"stage":"VERIFY"}');
  const r = run("session-restore.mjs", { cwd: dir });
  allowed(r);
  const out = JSON.parse(r.stdout);
  assert.equal(out.hookSpecificOutput.hookEventName, "SessionStart");
  assert.match(out.hookSpecificOutput.additionalContext, /VERIFY/);
});

test("session-save: captures deterministic git facts (HEAD, branch), no <fill> placeholder (upgrade)", (t) => {
  const { dir, git } = gitRepo(t);
  writeFileSync(join(dir, "a.txt"), "x");
  git("add", "a.txt");
  git("commit", "-q", "-m", "seed commit");
  allowed(run("session-save.mjs", { cwd: dir, trigger: "auto" }));
  const rawState = readFileSync(join(dir, ".claude", ".session-state"), "utf8");
  assert.ok(!rawState.includes("<fill"), "the <fill> placeholders must be gone");
  const state = JSON.parse(rawState);
  assert.match(state.git.head, /seed commit/, "HEAD subject is captured");
  assert.ok(state.git.branch, "the branch is captured");
});

test("session-restore: frames the snapshot as a hypothesis, not ground truth (upgrade)", (t) => {
  const dir = tmp(t);
  put(dir, ".claude/.session-state", '{"stage":"VERIFY"}');
  const out = JSON.parse(run("session-restore.mjs", { cwd: dir }).stdout);
  assert.match(out.hookSpecificOutput.additionalContext, /HYPOTHESIS/);
  assert.match(out.hookSpecificOutput.additionalContext, /VERIFY/, "the saved note still rides along");
});

test("session-restore: a snapshot older than the staleness window is flagged STALE (upgrade)", (t) => {
  const dir = tmp(t);
  const old = new Date(Date.now() - 30 * 86400000).toISOString();
  put(dir, ".claude/.session-state", JSON.stringify({ saved_at: old, stage: "X" }));
  assert.match(run("session-restore.mjs", { cwd: dir }).stdout, /STALE/);
});

// --------------------------------------------------- seat surface

test("seat-surface: no seat file, a seat that does not parse, or a seat with no persona is silent", (t) => {
  const dir = tmp(t);
  silent(run("seat-surface.mjs", { cwd: dir }));
  put(dir, ".claude/active-persona.json", "{not json");
  silent(run("seat-surface.mjs", { cwd: dir }));
  put(dir, ".claude/active-persona.json", JSON.stringify({ anchors: ["x"] }));
  silent(run("seat-surface.mjs", { cwd: dir }));
  silent(run("seat-surface.mjs", "not json at all"));
});

test("seat-surface: surfaces the persona, its anchors and its declared anti-behaviors, and claims no hook enforces them", (t) => {
  const dir = tmp(t);
  put(dir, ".claude/active-persona.json", JSON.stringify({ persona: "acme-primary", title: "Acme lead engineer", anchors: ["OWASP ASVS", "the project CLAUDE.md"],
    anti_behaviors: { floor: ["irreversible-without-safety-net"], specific: ["ship-stub-as-done"] }, orchestration: { persona: "expediter" } }));
  const r = run("seat-surface.mjs", { cwd: dir, source: "startup" });
  allowed(r);
  const out = JSON.parse(r.stdout), text = out.hookSpecificOutput.additionalContext;
  assert.equal(out.hookSpecificOutput.hookEventName, "SessionStart");
  assert.match(out.systemMessage, /PERSONA SEAT: Acme lead engineer \(acme-primary\) surfaced \[startup\]/);
  assert.match(text, /You are seated as Acme lead engineer \(acme-primary\)/);
  assert.match(text, /Anchors: OWASP ASVS; the project CLAUDE\.md\./);
  assert.match(text, /Declared anti-behaviors \(rules you hold yourself to; no hook enforces them\): irreversible-without-safety-net, ship-stub-as-done\./);
  assert.match(text, /Orchestration layer: expediter/);
  assert.doesNotMatch(text, /enforced|hard-blocks|persona-conduct-guard/i, "nothing enforces the seat since the guard pack was retired");
  assert.match(text, /Hold the operator's ask-first gates/);
  assert.match(JSON.parse(run("seat-surface.mjs", { cwd: dir, source: "compact" }).stdout).hookSpecificOutput.additionalContext, /POST-COMPACTION/);
});

// --------------------------------------------------- orient hooks

test("the orient hooks do not claim an enforced gate", (t) => {
  for (const f of ["codebase-memory-orient.mjs", "graphify-orient.mjs", "mempalace-orient.mjs"]) {
    const text = readFileSync(join(HOOKS, f), "utf8");
    assert.ok(!/ENFORCED/.test(text), f + " still says ENFORCED");
    assert.ok(!/orient-gate BLOCKS/i.test(text), f + " still claims a blocking gate");
    assert.match(text, /orientation is advisory; read the graph and the memory before editing source/, f);
  }
  const { dir } = gitRepo(t);
  put(dir, "graphify-out/GRAPH_REPORT.md", "## God Nodes\n- core\n");
  const r = spawnSync(process.execPath, [join(HOOKS, "graphify-orient.mjs")], { cwd: dir, input: JSON.stringify({ cwd: dir }), encoding: "utf8", timeout: 30000 });
  allowed(r);
  const ctx = JSON.parse(r.stdout).hookSpecificOutput.additionalContext;
  assert.ok(!/ENFORCED/.test(ctx)); assert.match(ctx, /orientation is advisory/);
});

// --------------------------------------------------- this repository

test("this repository wires none of its own hooks for its sessions", () => {
  // A bundle or an installed copy ships no .claude/settings.json: that wires none.
  const file = join(REPO, ".claude/settings.json");
  const hooks = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).hooks ?? {} : {};
  const tokens = Object.values(hooks).flat().flatMap((g) => g.hooks ?? []).flatMap((h) => [h.command, ...(h.args ?? [])]).filter((s) => typeof s === "string");
  const ours = readdirSync(HOOKS).filter((f) => /\.(?:mjs|sh)$/.test(f));
  assert.deepEqual(tokens.filter((s) => ours.some((f) => s.replace(/\\/g, "/").includes("hooks/" + f))), [], "a handler in .claude/settings.json runs a file from hooks/");
});

test("the hooks folder holds no guard pack file and no file that imports one", () => {
  const retired = ["shell-operation", "operation", "lib", "lanes", "policy-manifest", "suite-evaluators", "dispatch-evaluators", "guard-bash", "guard-write", "guard-dispatch",
    "post-tool-entry", "subagent-start", "subagent-stop", "runtime-integrity-guard", "hook-integrity-guard", "deletion-guard", "protected-paths-guard", "commit-quality-guard",
    "persona-conduct-guard", "append-only-record-guard", "settings-integrity-guard", "drift-guard", "verification-guard", "visual-evidence-gate"];
  const files = readdirSync(HOOKS);
  assert.deepEqual(retired.filter((name) => files.includes(name + ".mjs")), [], "a retired file is back");
  const imports = new RegExp("from\\s+['\"]\\./(" + retired.join("|") + ")\\.mjs['\"]");
  for (const f of files.filter((name) => name.endsWith(".mjs"))) assert.doesNotMatch(readFileSync(join(HOOKS, f), "utf8"), imports, f + " imports a retired module");
});
