// scripts/persona-lint.mjs
//
// Validates a persona file against the construction template
// (references/persona-template.md) and a generated agent file against the agent
// contract (references/setup-workflow.md Stage 5). Enforces the anti-synthetic
// rail: a persona with no framework anchor is rejected, the same way a finding with
// no detection branch is rejected. Node built-ins only; read-only; reports, never fixes.
//
//   node scripts/persona-lint.mjs references/personas/<name>.md [more files]
//   node scripts/persona-lint.mjs --agent .claude/agents/<name>.md
//
// A .md file under a directory named "agents" is linted as an agent file without the flag.
// A file named *-primary.md is the house persona and must also carry ## Problem solving.
// Every other persona file is a roster persona: its header must also carry the runnable fields
// (a swarm from the template's list, description, tools, model, effort), unless its title is marked
// [CONTROLLER-ONLY], the main session's own persona, which is never emitted as an agent.
// Every persona file, whatever its kind, carries the shared destructive floor word for word.
// README.md files are skipped (they describe personas, they are not personas).

import { readFileSync } from "node:fs";

const MODEL_ALIASES = ["sonnet", "opus", "haiku", "fable", "inherit"];
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

// The swarms the template's header block lists, and the five whose seats judge and never write.
export const SWARMS = ["engineering", "red", "blue", "trust-and-safety", "code-review", "ship", "architect", "verify"];
export const READ_ONLY_SWARMS = ["red", "trust-and-safety", "code-review", "architect", "verify"];

// The host's built-in tools a dispatched agent can hold; an MCP tool passes by its mcp__ prefix.
// A name outside this list is a typo until the host adds the tool, and then it is added here.
const KNOWN_TOOLS = ["Read", "Edit", "Write", "NotebookEdit", "Bash", "PowerShell", "Grep", "Glob", "Skill",
  "WebFetch", "WebSearch", "ToolSearch", "LSP", "Monitor", "TodoWrite", "SendMessage", "TaskStop",
  "ListMcpResourcesTool", "ReadMcpResourceTool", "Agent", "Task"];

// One problem line per bad value. A persona header names a model by alias only; an agent file in
// a project may also carry a full model id, because the host accepts one there.
const aliasProblems = (model) => MODEL_ALIASES.includes(model) ? []
  : ["model must be one of " + MODEL_ALIASES.join(", ") + ": an alias, never a version (got " + model + ")"];
const modelProblems = (model) => MODEL_ALIASES.includes(model) || /^claude-[a-z0-9][a-z0-9.-]*$/.test(model) ? []
  : ["model must be one of " + MODEL_ALIASES.join(", ") + " or a full model id (got " + model + ")"];
const effortProblems = (effort) => EFFORTS.includes(effort) ? []
  : ["effort must be one of " + EFFORTS.join(", ") + " (got " + effort + ")"];

// Body of a "## <name>" section, or null when absent.
export function section(text, name) {
  const m = text.match(new RegExp("(^|\\n)##\\s*" + name + "\\b[^\\n]*\\n([\\s\\S]*?)(?=\\n##\\s|$)", "i"));
  return m ? m[2] : null;
}

// A flow list ("[a, b]" or "a, b") as an array of bare entries. A comma inside parentheses
// belongs to its entry, so Name(a, b) stays whole.
const list = (value) => String(value || "").replace(/^\[|\]$/g, "").split(/,(?![^(]*\))/).map((s) => s.trim().replace(/^["']|["']$/g, "")).filter(Boolean);

// Every word of a tools value, however it is spelled: a comma string, a flow list, quoted entries
// or a folded block list. This is how the Agent tool is seen in any spelling the host accepts.
export const toolNames = (value) => String(value || "").split(/[\s,\[\]]+/).map((t) => t.replace(/^-+|["']/g, "")).filter(Boolean);
// Task is the legacy name of the Agent tool; both let an agent spawn agents.
export const listsAgentTool = (value) => toolNames(value).some((t) => /^(Agent|Task)\b/.test(t));

// The persona header: the first fenced yaml block, read as the fields scripts/emit-agents.mjs turns
// into an agent file. A key starts at column 0; an indented line continues the value above it, and
// " #" starts a comment, as in YAML. anchors stays one string: an anchor may hold a comma in parentheses.
export function personaHeader(text) {
  const block = String(text).replace(/\r\n/g, "\n").match(/```ya?ml\n([\s\S]*?)\n```/);
  const raw = {};
  let key = null;
  for (const line of block ? block[1].split("\n") : []) {
    const bare = line.replace(/(^|\s)#.*$/, "");
    const kv = bare.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (kv) { key = kv[1]; raw[key] = kv[2].trim(); }
    else if (key && bare.trim()) raw[key] += " " + bare.trim();
  }
  const inner = (re) => ((raw.anti_behaviors || "").match(re) || [])[1];
  return {
    persona: raw.persona || "", title: raw.title || "", swarm: raw.swarm || "",
    description: raw.description || "", tools: list(raw.tools), model: raw.model || "", effort: raw.effort || "",
    anchors: (raw.anchors || "").replace(/^\[|\]$/g, "").trim(),
    floor: list(inner(/floor:\s*\[([^\]]*)\]/)), specific: list(inner(/specific:\s*\[([^\]]*)\]/)),
    controllerOnly: /\[CONTROLLER-ONLY\]/i.test(raw.title || ""),
  };
}

// The header tool list: every entry a tool the host knows, written Name or Name(pattern), and
// least privilege kept by construction: no roster persona lists the Agent tool, and a seat in a
// read-only swarm lists no Edit or Write. (An agent file in a project is not judged this way:
// nesting follows the host there. This is the roster's own rule.)
function toolProblems(h) {
  const problems = [];
  for (const entry of h.tools) {
    if (/^mcp__[\w.*-]+$/.test(entry)) continue;
    const m = entry.match(/^([A-Za-z][A-Za-z0-9_]*)(\(.*\))?$/);
    if (!m) problems.push("tools entry is not a tool name; write one flow list such as [Read, Grep, Glob], never a block list (got " + entry + ")");
    else if (!KNOWN_TOOLS.includes(m[1])) problems.push("tools names " + m[1] + ", which is not a tool a dispatched agent can hold (known: " + KNOWN_TOOLS.join(", ") + ", or an mcp__ name)");
  }
  if (listsAgentTool(h.tools.join(" "))) problems.push("tools must not list the Agent tool: no roster persona spawns agents (least privilege by construction)");
  if (READ_ONLY_SWARMS.includes(h.swarm) && h.tools.some((t) => /Edit|Write/.test(t))) {
    problems.push("tools must not list Edit or Write: a " + h.swarm + " seat judges and never writes (least privilege by construction)");
  }
  return problems;
}

// The header fields that make a roster persona runnable as an agent. A controller-only
// persona is exempt: it runs as the main session, so it has no agent file to fill.
function rosterProblems(text) {
  const h = personaHeader(text);
  if (h.controllerOnly) return [];
  const problems = [];
  // the id becomes the agent's name and its file name, so it may not hold a path or a separator
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(h.persona)) problems.push("persona id must be letters, digits, - or _ (it names the agent file; got " + h.persona + ")");
  // read from the header itself: a "swarm:" line further down the file does not stand in for it
  if (!SWARMS.includes(h.swarm)) problems.push("header swarm must be one of " + SWARMS.join(", ") + " (got " + (h.swarm || "none") + ")");
  if (!h.description) problems.push("header missing description (one sentence: when to dispatch this persona)");
  problems.push(...(h.tools.length ? toolProblems(h) : ["header missing tools (a non-empty list, the least set the role needs)"]));
  problems.push(...(h.model ? aliasProblems(h.model) : ["header missing model (an alias: " + MODEL_ALIASES.join(", ") + ")"]));
  problems.push(...(h.effort ? effortProblems(h.effort) : ["header missing effort (" + EFFORTS.join(", ") + ")"]));
  return problems;
}

// The shared destructive floor, as references/persona-template.md beside this script states it:
// the block (whitespace aside) and the five ids of the header. Read once; null when it cannot be.
const squash = (s) => s.replace(/\s+/g, " ").trim();
export function floorBlock(text) {
  const blocks = [...String(text).replace(/\r\n/g, "\n").matchAll(/```ya?ml\n([\s\S]*?)\n```/g)].map((m) => m[1]);
  const block = blocks.find((b) => /^irreversible_ops:/m.test(b));
  return block === undefined ? null : squash(block);
}
let canon;
function canonicalFloor() {
  if (canon === undefined) {
    try {
      const template = readFileSync(new URL("../references/persona-template.md", import.meta.url), "utf8");
      const block = floorBlock(template), ids = list((template.match(/\n\s*floor:\s*\[([^\]]*)\]/) || [])[1]);
      canon = block && ids.length ? { block, ids } : null;
    } catch { canon = null; }
  }
  return canon;
}

// Both forms of the floor in a persona file: the header ids, and the block copied word for word.
function floorProblems(text) {
  const want = canonicalFloor();
  if (!want) return ["cannot compare the shared destructive floor: references/persona-template.md, with its Layer 1 block, is not beside this script"];
  const problems = [], h = personaHeader(text), own = floorBlock(text);
  if (/(^|\n)\s*floor:/.test(text) && (h.floor.length !== want.ids.length || want.ids.some((id) => !h.floor.includes(id)))) {
    problems.push("anti_behaviors.floor must list the five shared floor ids: " + want.ids.join(", "));
  }
  if (/(^|\n)\s*specific:/.test(text) && !h.specific.length) problems.push("anti_behaviors.specific must name at least one persona-scoped anti-behavior");
  if (own === null) problems.push("missing the shared destructive floor block (copy Layer 1 of references/persona-template.md word for word)");
  else if (own !== want.block) problems.push("the shared destructive floor differs from Layer 1 of references/persona-template.md; it is copied word for word, never paraphrased");
  return problems;
}

// The Reasoning contract: the section exists and names cause, falsifier and evidence.
function reasoningProblems(text) {
  const body = section(text, "Reasoning");
  if (body === null) return ["missing ## Reasoning section (cause, falsifier, evidence chain)"];
  const lacking = ["cause", "falsifier", "evidence"].filter((w) => !new RegExp(w, "i").test(body));
  return lacking.length ? ["## Reasoning section lacks the word(s): " + lacking.join(", ")] : [];
}

// The frameworks references/problem-solving-frameworks.md names; a primary persona's
// ## Problem solving section must name at least one of them.
export const FRAMEWORKS = ["5 Whys", "Fishbone", "Fault Tree", "Bow-Tie", "Kepner-Tregoe", "Pareto", "DMAIC"];

// The house persona's problem-solving contract: the section exists and names a known framework.
function problemSolvingProblems(text) {
  const body = section(text, "Problem solving");
  if (body === null) return ["missing ## Problem solving section (a primary persona names its root-cause method; see references/problem-solving-frameworks.md)"];
  const named = FRAMEWORKS.some((f) => new RegExp(f.replace(/[-\s]/g, "[-\\s]?"), "i").test(body));
  return named ? [] : ["## Problem solving names none of the known frameworks: " + FRAMEWORKS.join(", ")];
}

// Returns { ok, problems } for a persona file's text. A primary (house) persona also needs
// its problem-solving section; the CLI sets primary for any *-primary.md path. A roster persona
// also needs its runnable header; the CLI sets roster for every other path. Every kind carries
// the shared destructive floor as the template states it.
export function validatePersona(text, { primary = false, roster = false } = {}) {
  const problems = [];
  const require_ = (re, label) => { if (!re.test(text)) problems.push("missing " + label); };

  require_(/(^|\n)\s*persona:\s*\S/, "persona id");
  require_(/(^|\n)\s*title:\s*\S/, "title");
  require_(/(^|\n)\s*swarm:\s*\S/, "swarm");

  // the anti-synthetic rail: anchors must exist and carry at least one entry
  const anchors = text.match(/(^|\n)\s*anchors:\s*\[([^\]]*)\]/);
  if (!anchors || !anchors[2].trim()) {
    problems.push("no framework anchor (the anti-synthetic rail: no anchor, no seat)");
  }

  require_(/(^|\n)\s*anti_behaviors:/, "anti_behaviors block");
  require_(/(^|\n)\s*floor:/, "anti_behaviors.floor");
  require_(/(^|\n)\s*specific:/, "anti_behaviors.specific");
  problems.push(...floorProblems(text));

  // the rail is anchor AND evidence contract (design spec section 19): require both
  require_(/(^|\n)#{1,6}\s*evidence contract\b/i, "Evidence contract section (the rail: anchor and evidence contract)");

  problems.push(...reasoningProblems(text));
  if (primary) problems.push(...problemSolvingProblems(text));
  if (roster) problems.push(...rosterProblems(text));

  return { ok: problems.length === 0, problems };
}

// Frontmatter as { key: rawValue } plus the body after it; null when there is none.
export function frontmatter(text) {
  const m = text.replace(/\r\n/g, "\n").match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) return null;
  const fields = {};
  let key = null;
  for (const line of m[1].split("\n")) {
    const kv = line.match(/^([A-Za-z][\w-]*):\s*(.*)$/);
    if (kv) { key = kv[1]; fields[key] = kv[2].trim(); }
    else if (key && line.trim()) fields[key] += " " + line.trim();   // list or folded continuation
  }
  return { fields, body: m[2] };
}

// Returns { ok, problems } for a generated agent file's text.
export function validateAgent(text) {
  const problems = [];
  const fm = frontmatter(text);
  if (!fm) return { ok: false, problems: ["missing YAML frontmatter (name, description, tools, model, effort)"] };
  const { fields, body } = fm;

  for (const k of ["name", "description", "tools", "model", "effort"]) {
    if (!fields[k]) problems.push("frontmatter missing " + k);
  }

  // The tool list is not judged here: nesting follows the host, so an agent may list Agent. The roster
  // keeps least privilege by construction instead: toolProblems above refuses it in a persona header,
  // and scripts/emit-agents.mjs refuses it in every file it writes into agents/.
  if (fields.model) problems.push(...modelProblems(fields.model.replace(/["']/g, "")));
  if (fields.effort) problems.push(...effortProblems(fields.effort.replace(/["']/g, "")));

  problems.push(...reasoningProblems(body));
  if (!/(^|\n)\s*(\*\*)?anchors(\*\*)?\s*:/i.test(body)) problems.push("missing anchors line");
  if (!/anti[-_ ]behaviou?rs[^\n]*\n(\s*\n)*\s*(-|\*|\d+\.|\[)/i.test(body)) problems.push("missing anti-behaviors list");
  if (section(body, "Brief contract") === null) problems.push("missing ## Brief contract section");

  return { ok: problems.length === 0, problems };
}

const isAgentPath = (p) => /(^|\/)agents\/[^/]+\.md$/.test(p.replace(/\\/g, "/"));

// CLI (only when this module is the entry point, never when imported)
const invokedDirectly = process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("persona-lint.mjs");
if (invokedDirectly) {
  const args = process.argv.slice(2);
  const agentFlag = args.includes("--agent");
  const paths = args.filter((a) => a !== "--agent" && !/(^|[\\/])README\.md$/i.test(a));
  if (!paths.length) { console.error("FAIL  no file given"); process.exit(1); }
  let failed = 0;
  for (const path of paths) {
    try {
      const text = readFileSync(path, "utf8");
      const agent = agentFlag || isAgentPath(path);
      const primary = /-primary\.md$/i.test(path);
      const r = agent ? validateAgent(text) : validatePersona(text, { primary, roster: !primary });
      if (!r.ok) { failed++; console.error("FAIL  " + path + "\n  " + r.problems.join("\n  ")); }
      else if (paths.length === 1) console.log("PASS  " + (agent ? "agent" : "persona") + " is well-formed: " + path);
    } catch (e) {
      failed++; console.error("FAIL  could not read " + path + ": " + e.message);
    }
  }
  if (failed) process.exit(1);
  if (paths.length > 1) console.log("PASS  " + paths.length + " files well-formed");
}
