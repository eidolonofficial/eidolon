// scripts/eidolon-audit.mjs
//
// Audits the eidolon harness's own integrity: every path that a document names resolves
// to a real file (the router, the root guides, the hooks guide, every reference and every
// agent file), every persona passes the anti-synthetic rail, and every hook that a
// settings file wires exists. This repository wires none of its own hooks, and since
// 0.3 the installer wires none either, so the settings check is the whole hook check.
// Node built-ins only; read-only; reports, never fixes.
// Exits non-zero on any problem. This is the recursive-verification antibehavior
// defense (design spec section 10) applied to the whole harness, not just the records.
//
//   node scripts/eidolon-audit.mjs            # audit the repo it lives in
//   node scripts/eidolon-audit.mjs PATH       # audit another checkout

import { readFileSync, existsSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { validatePersona } from "./persona-lint.mjs";

// Repo-relative paths a doc names (references/, hooks/, scripts/, workflows/ and agents/ with a real extension).
// The negative lookbehind keeps it to repo-relative paths: a references/ that is a
// suffix of a longer external path (e.g. ~/.claude/skills/.../references/x.md) is not
// a repo reference and is skipped. An agents/ path counts only when the file name starts with a
// lowercase letter: agents/NAME.md is a placeholder, and a project's own .claude/agents/ is not this folder.
// docs/ and the json and yaml files are left out on purpose: the documents name dated examples there
// (docs/spec/DATE-SLUG.md, hooks/hooks.json of a plugin) that are not files of this repository.
export function extractRefs(text) {
  const re = /(?<![A-Za-z0-9_.\/-])(?:(?:references|hooks|scripts|workflows)\/|agents\/(?=[a-z]))[A-Za-z0-9_.\/-]+\.(?:md|mjs|cjs|sh|js)\b/g;
  return [...new Set(String(text).match(re) || [])];
}

// The documents whose path references must resolve. Until 0.3 this was SKILL.md alone, so a reference could go on
// naming a file after it was deleted. references/personas/examples/ is left out: those personas describe other
// projects and name those projects' files.
function documents(root) {
  const out = ["SKILL.md", "README.md", "CLAUDE.md", "hooks/README.md"].filter((f) => existsSync(join(root, f)));
  for (const dir of ["references", "agents"]) {
    if (!existsSync(join(root, dir))) continue;
    for (const f of readdirSync(join(root, dir), { recursive: true }).map(String).sort()) {
      const rel = dir + "/" + f.replaceAll("\\", "/");
      if (rel.endsWith(".md") && !rel.startsWith("references/personas/examples/")) out.push(rel);
    }
  }
  return out;
}

export function auditRepo(root) {
  const problems = [];

  // 1. reference integrity: every path that a document names must exist
  for (const doc of documents(root)) {
    for (const ref of extractRefs(readFileSync(join(root, doc), "utf8"))) {
      if (!existsSync(join(root, ref))) problems.push(doc + " references a missing file: " + ref);
    }
  }

  // 2. persona rail: every persona file must pass the anti-synthetic rail
  const pdir = join(root, "references", "personas");
  if (existsSync(pdir)) {
    const files = readdirSync(pdir, { recursive: true })
      .map(String)
      .filter((f) => f.endsWith(".md") && !/README/i.test(f));
    for (const f of files) {
      // The same rule the lint's command line uses: a house persona (*-primary.md) carries its problem-solving
      // section, and every other persona the runnable header an agent file is made from.
      const primary = /-primary\.md$/i.test(f);
      const r = validatePersona(readFileSync(join(pdir, f), "utf8"), { primary, roster: !primary });
      if (!r.ok) problems.push("persona fails the rail (" + f + "): " + r.problems.join(", "));
    }
  }

  // 3. settings: every hook path a settings file wires must exist (this repository's own file wires none)
  const settings = join(root, ".claude", "settings.json");
  if (existsSync(settings)) {
    try {
      const j = JSON.parse(readFileSync(settings, "utf8"));
      const wired = JSON.stringify(j).match(/\$\{CLAUDE_PROJECT_DIR\}\/[A-Za-z0-9_.\/-]+\.(mjs|cjs|js|sh)/g) || [];
      for (const a of [...new Set(wired)]) {
        const rel = a.replace(/\$\{CLAUDE_PROJECT_DIR\}\//, "");
        if (!existsSync(join(root, rel))) problems.push("settings.json wires a missing hook: " + rel);
      }
    } catch { problems.push("settings.json is not valid JSON"); }
  }

  return { ok: problems.length === 0, problems };
}

// CLI
const invokedDirectly = process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("eidolon-audit.mjs");
if (invokedDirectly) {
  const root = process.argv[2] || join(dirname(fileURLToPath(import.meta.url)), "..");
  const r = auditRepo(root);
  if (r.ok) {
    console.log("PASS  eidolon harness is coherent: references resolve, personas pass the rail, wired hooks exist.");
    process.exit(0);
  }
  console.error("FAIL  eidolon audit found " + r.problems.length + " problem(s):\n  " + r.problems.join("\n  "));
  process.exit(1);
}
