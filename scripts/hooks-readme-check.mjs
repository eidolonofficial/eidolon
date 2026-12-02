// scripts/hooks-readme-check.mjs
//
// Fails when hooks/README.md drifts from the code: the wiring table and the example entry against the installer's
// --guards plan (this repository wires none of its own hooks, so the plan is the one source of the wiring), the three
// evaluator tables against suite-evaluators.mjs and guard-dispatch.mjs (same names, same order), the --project arg on a
// wired entry that has one, the "What asks" heading, a hook file with no README row, the table of conditional skips
// against the test files, and any em or en dash. It needs no settings file, so it runs the same in a checkout, a bundle
// and an installed copy. Read-only; reports, never fixes.
//
//   node scripts/hooks-readme-check.mjs          # check the repo it lives in
//   node scripts/hooks-readme-check.mjs PATH     # check another checkout

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { planInstall } from "./install.mjs";
import { stable } from "../hooks/policy-manifest.mjs";

const SHARED = ["lib.mjs", "operation.mjs", "shell-operation.mjs", "confined-path.mjs",
  "suite-evaluators.mjs", "dispatch-evaluators.mjs", "lanes.mjs", "policy-manifest.mjs", "trusted-exe.mjs"];
const DASH = /[\u2013\u2014]/;
const PROJECT_DIR = "${CLAUDE_PROJECT_DIR}";
// A place where a test can be skipped or parked: a skip or todo option, or a .skip( or .todo( call.
const SKIP_SITE = /\b(?:skip|todo)\s*:|\.(?:skip|todo)\(/g;

// The .claude/settings.json that `install.mjs --project PATH --guards` would write into a project with no settings of
// its own. planInstall only plans: nothing is installed. It needs a folder that exists, and this script's own folder
// serves: it holds no Claude settings, and no temp folder has to be made and removed, so the check writes nothing.
// (A version that made a temp folder was asked about by the pack's own script scan; hooks/review-round6 T2b caught it.)
const HERE = dirname(fileURLToPath(import.meta.url));
export function guardsSettings() {
  const item = planInstall({ project: HERE, wireHooks: true }).items.find((i) => typeof i.text === "string" && i.path.split(sep).join("/").endsWith("/.claude/settings.json"));
  return JSON.parse(item.text);
}

// Cells of the first table after the heading that starts with `title`; \| inside a cell is a literal pipe.
function table(readme, title) {
  const lines = readme.split(/\r?\n/);
  const at = lines.findIndex((l) => /^#{1,6}\s/.test(l) && l.replace(/^#+\s*/, "").startsWith(title));
  if (at < 0) return null;
  const rows = [];
  for (let i = at + 1; i < lines.length; i++) {
    if (/^#{1,6}\s/.test(lines[i])) break;
    if (!lines[i].startsWith("|")) { if (rows.length) break; continue; }
    const cells = lines[i].replace(/^\||\|\s*$/g, "").split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
    if (cells.every((c) => /^:?-+:?$/.test(c))) continue;
    rows.push(cells);
  }
  return rows.slice(1); // drop the header row
}
const bare = (cell) => cell.replace(/`/g, "").trim();

function wiredFromSettings(settings) {
  const out = [];
  for (const [event, groups] of Object.entries(settings.hooks || {}))
    for (const group of groups) for (const h of group.hooks || []) {
      const file = [h.command, ...(h.args || [])].map(String).find((s) => /\.mjs$/.test(s)) || "?";
      out.push({ key: `${event} | ${group.matcher || "(empty)"} | ${file.replace(PROJECT_DIR + "/", "")}`, project: (h.args || []).includes("--project") });
    }
  return out;
}

function names(source, pattern) {
  const m = source.match(pattern);
  return m ? m[1].split(",").map((s) => s.trim()).filter(Boolean) : null;
}

function compareList(label, expected, actual, problems) {
  if (!actual) { problems.push(`${label}: no table found in hooks/README.md`); return; }
  for (const e of expected) if (!actual.includes(e)) problems.push(`${label}: README is missing ${e}`);
  for (const a of actual) if (!expected.includes(a)) problems.push(`${label}: README lists ${a}, which the code does not run`);
  if (!problems.some((p) => p.startsWith(label + ":")) && expected.join() !== actual.join())
    problems.push(`${label}: order differs. code: ${expected.join(", ")}. README: ${actual.join(", ")}`);
}

export function checkReadme(root, readme) {
  const problems = [];
  const hooks = join(root, "hooks");

  // (a) wiring: the table and the example entry against what --guards would write
  let settings = null;
  try { settings = guardsSettings(); } catch (e) { problems.push("wiring: cannot read the installer's --guards plan: " + e.message); }
  if (settings) {
    const wired = wiredFromSettings(settings);
    const wiring = table(readme, "Wiring");
    const listed = wiring && wiring.map((r) => `${bare(r[0])} | ${bare(r[1])} | ${bare(r[2])}`);
    if (!listed) problems.push("wiring: no table found in hooks/README.md");
    else {
      const keys = wired.map((w) => w.key);
      for (const w of wired) {
        const at = listed.indexOf(w.key);
        if (at < 0) problems.push(`wiring: README is missing ${w.key}`);
        else if (w.project && !String(wiring[at][3] || "").includes("--project")) problems.push(`wiring: README row for ${w.key} lacks the --project arg`);
      }
      for (const l of listed) if (!keys.includes(l)) problems.push(`wiring: README lists ${l}, which the installer's --guards plan does not wire`);
    }
    // The first json block of the Wiring section is one hook group exactly as the plan writes it: command, args, timeout, onFailure.
    const section = readme.split(/^#{1,6}\s+/m).find((s) => s.startsWith("Wiring")) || "";
    let example = null;
    try { example = JSON.parse(/```json\r?\n([\s\S]*?)```/.exec(section)[1]); } catch { /* no block, or not JSON: reported below */ }
    if (!example || !Object.values(settings.hooks || {}).flat().some((group) => stable(group) === stable(example)))
      problems.push("wiring: the example entry under Wiring is not an entry the installer's --guards plan writes");
  }

  // (b) evaluators, in code order
  const suite = readFileSync(join(hooks, "suite-evaluators.mjs"), "utf8");
  const dispatch = readFileSync(join(hooks, "guard-dispatch.mjs"), "utf8");
  for (const [label, title, expected] of [
    ["bash evaluators", "Bash and PowerShell evaluators", names(suite, /export const bashEvaluators = \[([^\]]*)\]/)],
    ["write evaluators", "Write and Edit evaluators", names(suite, /export const writeEvaluators = \[([^\]]*)\]/)],
    ["dispatch evaluators", "Dispatch evaluators", names(dispatch, /runSuite\(\[([^\]]*)\]\)/)],
  ]) {
    if (!expected) { problems.push(`${label}: cannot read the evaluator list from the code`); continue; }
    const rows = table(readme, title);
    compareList(label, expected, rows && rows.map((r) => bare(r[1])), problems);
  }

  // (c) every hook file has a row; shared modules are named on the "Shared modules" line
  const rowLines = readme.split(/\r?\n/).filter((l) => l.startsWith("|"));
  const sharedLine = readme.split(/\r?\n/).find((l) => l.startsWith("Shared modules:")) || "";
  for (const f of readdirSync(hooks).filter((n) => n.endsWith(".mjs") && !n.endsWith(".test.mjs")).sort()) {
    if (SHARED.includes(f)) { if (!sharedLine.includes(f)) problems.push(`shared module ${f} is not on the "Shared modules" line`); }
    else if (!rowLines.some((l) => l.includes(f))) problems.push(`hook ${f} has no row in hooks/README.md`);
  }

  // (e) the "What asks" section
  if (!/^#{1,6}\s+What asks\s*$/m.test(readme)) problems.push('hooks/README.md has no "What asks" heading');

  // (f) conditional skips: the table has one row per skip site of each test file, so a skip cannot be added unseen.
  // shortcut: it counts skip sites per file and reads neither the test titles nor the reasons, and a platform branch
  // inside a test body (an if around some assertions) is not a skip site: those are listed by hand under the table.
  // Upgrade to matching titles and reasons when a row is found to describe the wrong test.
  const skipRows = (table(readme, "Conditional skips") || []).map((r) => bare(r[0]));
  for (const dir of ["hooks", "scripts"]) {
    if (!existsSync(join(root, dir))) continue; // a copy that ships one of the two folders is checked for that one
    const files = readdirSync(join(root, dir)).filter((n) => n.endsWith(".test.mjs")).sort();
    for (const f of files) {
      const sites = (readFileSync(join(root, dir, f), "utf8").match(SKIP_SITE) || []).length;
      const rows = skipRows.filter((r) => r === `${dir}/${f}`).length;
      if (sites !== rows) problems.push(`skips: ${dir}/${f} has ${sites} skip site(s) and the README table of conditional skips lists ${rows}`);
    }
    for (const r of new Set(skipRows)) if (r.startsWith(dir + "/") && !files.includes(r.slice(dir.length + 1))) problems.push(`skips: README lists ${r}, which is not a test file`);
  }

  // (d) dashes
  readme.split(/\r?\n/).forEach((l, i) => { if (DASH.test(l)) problems.push(`hooks/README.md line ${i + 1}: em or en dash`); });

  return problems;
}

const invokedDirectly = process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("hooks-readme-check.mjs");
if (invokedDirectly) {
  const root = process.argv[2] || join(dirname(fileURLToPath(import.meta.url)), "..");
  const path = join(root, "hooks", "README.md");
  if (!existsSync(path)) { console.error("FAIL  hooks/README.md not found"); process.exit(1); }
  const problems = checkReadme(root, readFileSync(path, "utf8"));
  if (problems.length) { console.error(problems.map((p) => "FAIL  " + p).join("\n")); process.exit(1); }
  console.log("PASS  hooks/README.md matches the code: wiring, evaluator order, hook rows, conditional skips, no dashes.");
}
