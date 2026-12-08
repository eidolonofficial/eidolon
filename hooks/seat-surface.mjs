// hooks/seat-surface.mjs
//
// SessionStart (ALL sources) -- surfaces the seated persona IN CONTEXT from message 1:
// its identity, its anchors and the anti-behaviors it declares, so a fresh or continued
// session operates AS the persona instead of drifting into unseated, un-oriented work.
// Nothing enforces the seat since 0.3: the guard that blocked a declared anti-behavior left
// with the guard pack. The lines are rules the session holds itself to, and the review
// lenses and the cold verifier check the work.
//
// Reads .claude/active-persona.json (the Stage-10 seat). Additive, never blocks, never
// crashes a session start (sibling of session-restore / the conductor standard Generic: it
// reads the seat written by Stage 10 and any orchestration marker; no repo specifics.
import { readFileSync } from "node:fs";
import { join } from "node:path";

let raw = "";
process.stdin.on("data", (c) => (raw += c));
process.stdin.on("end", () => {
  let j = {};
  try { j = JSON.parse((raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw).trim() || "{}"); } catch {}
  const source = String(j.source || "startup");
  const cwd = String(j.cwd || process.cwd());

  let seat = {};
  try { seat = JSON.parse(readFileSync(join(cwd, ".claude", "active-persona.json"), "utf8")) || {}; }
  catch { process.exit(0); } // no seat -- nothing to surface, never block
  if (!seat.persona && !seat.title) process.exit(0);

  const title = String(seat.title || seat.persona);
  const pid = String(seat.persona || "?");
  const anchors = Array.isArray(seat.anchors) ? seat.anchors : [];
  const ab = seat.anti_behaviors || {};
  const lines = [...(ab.floor || []), ...(ab.specific || [])];
  const orch = seat.orchestration && seat.orchestration.persona;

  const directive =
    "PERSONA SEAT (every-pass surface). You are seated as " + title + " (" + pid + "). " +
    (anchors.length ? "Anchors: " + anchors.join("; ") + ". " : "") +
    (lines.length
      ? "Declared anti-behaviors (rules you hold yourself to; no hook enforces them): " + lines.join(", ") + ". "
      : "") +
    "Operate under this persona. " +
    (orch ? "Orchestration layer: " + orch + " (the orchestration seat is in .claude/active-persona.json; see references/conductor-standard.md). " : "") +
    (source === "compact"
      ? "POST-COMPACTION: work is likely in flight -- state the mode and continue the in-flight task; do not re-run setup."
      : "Hold the operator's ask-first gates as stop-and-confirm.");

  process.stdout.write(JSON.stringify({
    systemMessage: "PERSONA SEAT: " + title + " (" + pid + ") surfaced [" + source + "]",
    hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: directive },
  }));
  process.exit(0);
});
