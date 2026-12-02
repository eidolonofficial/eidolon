// hooks/persona-conduct-guard.test.mjs
// Seat-time anti-synthetic rail: a persona seated with teeth (declared anti-behaviors)
// but no framework anchor is the synthetic persona the rail forbids ("no anchor, no
// seat"). These tests pin the seat-boundary gate AND prove the existing anti-behavior
// detection is preserved unchanged.

import { test } from "node:test";
import assert from "node:assert/strict";
import { hasAnchor, evaluateSeat, isExpediterSeat, globMatches } from "./persona-conduct-guard.mjs";

const anchored = {
  persona: "fullstack-engineer",
  title: "Full-stack engineer",
  anchors: ["TDD", "project coding style"],
  anti_behaviors: { floor: ["irreversible-without-safety-net"], specific: ["ship-stub-as-done"] },
};
const unanchored = { ...anchored, anchors: [] };
const teethless = { persona: "x", title: "X", anchors: [], anti_behaviors: { floor: [], specific: [] } };

test("hasAnchor: true for a non-empty anchors array, false for missing/empty/whitespace", () => {
  assert.equal(hasAnchor(anchored), true);
  assert.equal(hasAnchor({ anchors: [] }), false);
  assert.equal(hasAnchor({ anchors: ["   "] }), false);
  assert.equal(hasAnchor({}), false);
  assert.equal(hasAnchor(null), false);
  assert.equal(hasAnchor({ anchor: "OWASP ASVS v5.0.0" }), true); // tolerate singular string
});

test("hasAnchor counts only non-empty string entries (nested/numeric are not real anchors)", () => {
  assert.equal(hasAnchor({ anchors: [["TDD"]] }), false, "a nested array is not a named anchor");
  assert.equal(hasAnchor({ anchors: [5] }), false, "a number is not a named anchor");
  assert.equal(hasAnchor({ anchors: [{}] }), false, "an object is not a named anchor");
  assert.equal(hasAnchor({ anchors: ["OWASP ASVS", 5] }), true, "a real string entry still counts");
});

test("repairing the seat file is allowed even under an unanchored seat (the recovery path must be reachable)", () => {
  // a normal action under an unanchored seat is still blocked...
  assert.equal(evaluateSeat(unanchored, "Write", { file_path: "src/x.mjs", content: "ok" }).kind, "no-anchor");
  // ...but a Write/Edit to the seat file itself must be allowed, or the documented fix is unreachable
  assert.equal(evaluateSeat(unanchored, "Write", { file_path: "C:/proj/.claude/active-persona.json", content: "{}" }), null);
  assert.equal(evaluateSeat(unanchored, "Edit", { file_path: ".claude/active-persona.json" }), null);
});

test("THE GAP: a seated persona with teeth but no anchor is BLOCKED (no anchor, no seat)", () => {
  const v = evaluateSeat(unanchored, "Bash", { command: "ls" });
  assert.ok(v, "an unanchored persona with teeth must not be allowed to act");
  assert.equal(v.kind, "no-anchor");
});

test("a benign action under a properly anchored persona is allowed", () => {
  assert.equal(evaluateSeat(anchored, "Bash", { command: "ls -la" }), null);
});

test("no-op when no anti-behaviors are declared, even without an anchor (nothing to enforce)", () => {
  assert.equal(evaluateSeat(teethless, "Bash", { command: "ls" }), null);
});

test("preserved: an anchored persona still blocks its detectable anti-behavior (rm -rf)", () => {
  const v = evaluateSeat(anchored, "Bash", { command: "rm -rf build" });
  assert.ok(v);
  assert.equal(v.kind, "anti-behavior");
  assert.equal(v.behavior, "irreversible-without-safety-net");
});

test("preserved: an anchored persona blocks a shipped stub in a code file", () => {
  const v = evaluateSeat(anchored, "Write", { file_path: "x.mjs", content: "function f(){ throw new Error('not implemented yet'); }" });
  assert.ok(v);
  assert.equal(v.kind, "anti-behavior");
  assert.equal(v.behavior, "ship-stub-as-done");
});

test("the anchor gate precedes anti-behavior detection: unanchored + rm -rf reports no-anchor first", () => {
  const v = evaluateSeat(unanchored, "Bash", { command: "rm -rf /" });
  assert.equal(v.kind, "no-anchor", "an ungrounded persona should not act at all, regardless of the specific action");
});

// --- The Expediter lock: the controller's persona is never a subagent's seat ---

const expediterSeat = {
  persona: "expediter",
  title: "The Expediter",
  anchors: ["DMAIC"],
  anti_behaviors: { floor: ["irreversible-without-safety-net"], specific: [] },
};
const bareExpediterSeat = { persona: "the-expediter", title: "", anchors: [], anti_behaviors: { floor: [], specific: [] } };

test("isExpediterSeat recognizes the persona under its plain spellings, and nothing else", () => {
  assert.equal(isExpediterSeat({ persona: "expediter" }), true);
  assert.equal(isExpediterSeat({ persona: "the-expediter" }), true);
  assert.equal(isExpediterSeat({ persona: "x", title: "The Expediter (orchestration)" }), true);
  assert.equal(isExpediterSeat({ persona: "backend-data-engineer" }), false);
  assert.equal(isExpediterSeat(null), false);
});

test("THE LOCK: a subagent seated as the Expediter is hard-stopped on ANY action", () => {
  const v = evaluateSeat(expediterSeat, "Bash", { command: "ls" }, { isSubagent: true });
  assert.ok(v, "a subagent must never act under the Expediter seat");
  assert.equal(v.kind, "subagent-expediter");
});

test("the lock does not require teeth: a bare Expediter seat in a subagent is still blocked", () => {
  const v = evaluateSeat(bareExpediterSeat, "Bash", { command: "ls" }, { isSubagent: true });
  assert.ok(v, "the lock is identity-based, not teeth-based");
  assert.equal(v.kind, "subagent-expediter");
});

test("the lock precedes the seat-repair carve-out: a subagent cannot keep the seat by editing the seat file", () => {
  const v = evaluateSeat(expediterSeat, "Write", { file_path: ".claude/active-persona.json", content: "{}" }, { isSubagent: true });
  assert.ok(v, "seat repair must not be an escape hatch for the lock");
  assert.equal(v.kind, "subagent-expediter");
});

test("the main session keeps full Expediter use: no ctx or isSubagent:false changes nothing", () => {
  assert.equal(evaluateSeat(expediterSeat, "Bash", { command: "ls" }), null);
  assert.equal(evaluateSeat(expediterSeat, "Bash", { command: "ls" }, { isSubagent: false }), null);
});

// --- The [CONTROLLER-ONLY] title tag: a persona that declares itself controller-only is locked the same way ---
// references/personas/fable-conductor.md carries the tag in its title and says this guard honors it.

const taggedSeat = {
  persona: "fable-conductor",
  title: "The Fable Conductor - long-horizon cascade controller [CONTROLLER-ONLY]",
  anchors: ["conductor-standard"],
  anti_behaviors: { floor: ["irreversible-without-safety-net"], specific: [] },
};

test("isExpediterSeat treats a title that carries the [CONTROLLER-ONLY] tag as a controller-only seat, and only the tag", () => {
  assert.equal(isExpediterSeat(taggedSeat), true);
  assert.equal(isExpediterSeat({ persona: "release-captain", title: "Release captain [controller-only]" }), true, "the tag is read in any letter case");
  assert.equal(isExpediterSeat({ persona: "release-captain", title: "Release captain" }), false, "no tag, no lock");
  assert.equal(isExpediterSeat({ persona: "release-captain", title: "Cascade controller" }), false, "the bare word controller is not the tag");
  assert.equal(isExpediterSeat({ persona: "release-captain", title: "Controller-only by convention" }), false, "the words without the brackets are not the tag");
  assert.equal(isExpediterSeat({ persona: "builder [CONTROLLER-ONLY]", title: "Builder" }), false, "the tag counts in the title, not in the persona id");
});

test("a subagent seated under a [CONTROLLER-ONLY] title is hard-stopped on any action; the main session keeps the seat", () => {
  assert.equal(evaluateSeat(taggedSeat, "Bash", { command: "ls" }, { isSubagent: true })?.kind, "subagent-expediter");
  assert.equal(evaluateSeat({ ...taggedSeat, anchors: [], anti_behaviors: { floor: [], specific: [] } }, "Bash", { command: "ls" }, { isSubagent: true })?.kind, "subagent-expediter", "the lock does not require teeth");
  assert.equal(evaluateSeat(taggedSeat, "Write", { file_path: ".claude/active-persona.json", content: "{}" }, { isSubagent: true })?.kind, "subagent-expediter", "seat repair is no way around the lock");
  assert.equal(evaluateSeat(taggedSeat, "Bash", { command: "ls" }), null);
  assert.equal(evaluateSeat(taggedSeat, "Bash", { command: "ls" }, { isSubagent: false }), null);
  assert.equal(evaluateSeat(taggedSeat, "Bash", { command: "rm -rf build" })?.kind, "anti-behavior", "the persona's own teeth still bind the main session");
});

test("a subagent under any non-Expediter persona is judged by the ordinary rules only", () => {
  assert.equal(evaluateSeat(anchored, "Bash", { command: "ls" }, { isSubagent: true }), null);
  const v = evaluateSeat(anchored, "Bash", { command: "rm -rf build" }, { isSubagent: true });
  assert.equal(v.kind, "anti-behavior", "the lock must not weaken existing enforcement for other personas");
});

// --- Whose seat it is: the lock is about a worker holding the controller seat itself ---
// evalPersonaConduct passes ownSeat: false when a worker has no actor-scoped seat and falls back to the shared
// .claude/active-persona.json the controller seated. That worker answers to the shared seat's declared lines as under
// any other seat; only a seat that is the worker's own locks it (docs/fixes/FIX-2026-12-01-controller-only-seat-blocked-workers.md).

test("a worker that falls back to a shared controller-only seat is judged by that seat's declared lines, not locked", () => {
  const shared = { isSubagent: true, ownSeat: false };
  assert.equal(evaluateSeat(taggedSeat, "Bash", { command: "npm test" }, shared), null);
  assert.equal(evaluateSeat(expediterSeat, "Bash", { command: "npm test" }, shared), null, "the Expediter in the shared seat is the controller's seat, not the worker's");
  assert.equal(evaluateSeat(bareExpediterSeat, "Bash", { command: "ls" }, shared), null, "a bare shared seat declares nothing to enforce");
  const v = evaluateSeat(taggedSeat, "Bash", { command: "rm -rf build" }, shared);
  assert.equal(v?.kind, "anti-behavior", "the shared seat's teeth still bind the worker");
  assert.equal(v.behavior, "irreversible-without-safety-net");
  assert.equal(evaluateSeat({ ...taggedSeat, anchors: [] }, "Bash", { command: "ls" }, shared)?.kind, "no-anchor", "the anchor gate still applies");
});

test("the lock holds for a worker's own controller-only seat, and for a caller that passes only isSubagent", () => {
  for (const seat of [taggedSeat, expediterSeat, bareExpediterSeat]) {
    assert.equal(evaluateSeat(seat, "Bash", { command: "npm test" }, { isSubagent: true, ownSeat: true })?.kind, "subagent-expediter");
    assert.equal(evaluateSeat(seat, "Bash", { command: "npm test" }, { isSubagent: true })?.kind, "subagent-expediter", "no ownSeat means the seat is the worker's own");
  }
  assert.equal(evaluateSeat(taggedSeat, "Bash", { command: "npm test" }, { isSubagent: false, ownSeat: false }), null, "the main session is unchanged");
});

test("globMatches reads * as any run and ? as one character, and stays fast on a pattern of many stars", () => {
  const seat = ".claude/active-persona.json";
  for (const p of ["*", "*.json", ".claude/*", "*persona*", "?claude/active-persona.json", "*/active-*.json", "**"]) assert.equal(globMatches(p, seat), true, p);
  for (const p of ["*.log", "src/*", "claude/*", "*q", ".claude/active", ""]) assert.equal(globMatches(p, seat), false, p);
  const started = process.hrtime.bigint();
  assert.equal(globMatches("*".repeat(5000) + "q", seat), false);
  assert.equal(globMatches("*a".repeat(5000) + "q", seat), false);
  assert.ok(Number(process.hrtime.bigint() - started) / 1e6 < 500, "a pattern of many stars is matched in well under a second");
});
