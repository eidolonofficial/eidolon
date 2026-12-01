// scripts/emit-agents.test.mjs
// The roster is runnable: every roster persona becomes an agent file that passes the agent
// contract, least privilege holds by construction, and --check catches every way agents/ can
// drift from its sources. Each mutation is tried on a throwaway copy, never on the repository.

import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { generateAgents, checkAgents } from "./emit-agents.mjs";
import { frontmatter, personaHeader, section, validateAgent } from "./persona-lint.mjs";

const here = dirname(fileURLToPath(import.meta.url)), repo = join(here, "..");
const run = (...args) => spawnSync(process.execPath, [join(here, "emit-agents.mjs"), ...args], { encoding: "utf8" });

// A throwaway checkout holding only what the emitter reads, plus the committed agents/ when asked.
function copyOf(t, { agents = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), "emit-agents-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const rel of ["references/personas", "references/agents", "references/persona-template.md", ...(agents ? ["agents"] : [])]) {
    cpSync(join(repo, rel), join(root, rel), { recursive: true });
  }
  return root;
}
const bytesOf = (dir) => new Map(readdirSync(dir).sort().map((name) => [name, readFileSync(join(dir, name))]));
const sameBytes = (a, b) => assert.deepEqual([...a].map(([n, x]) => [n, x.toString("hex")]), [...b].map(([n, x]) => [n, x.toString("hex")]));

// The roster as the emitter sees it: every persona file in the folder, by header.
const personaDir = join(repo, "references", "personas");
const roster = readdirSync(personaDir).filter((f) => f.endsWith(".md") && !/^README\.md$/i.test(f))
  .map((f) => { const text = readFileSync(join(personaDir, f), "utf8").replace(/\r\n/g, "\n"); return { text, ...personaHeader(text) }; });
const emitted = roster.filter((p) => !p.controllerOnly);
const toolsOf = (agentText) => frontmatter(agentText).fields.tools.split(",").map((t) => t.trim());

test("generating into an empty folder writes one valid agent per roster persona, and the hand-written agents", (t) => {
  const root = copyOf(t, { agents: false });
  const out = run(root);
  assert.equal(out.status, 0, out.stdout + out.stderr);
  const files = bytesOf(join(root, "agents"));
  assert.deepEqual([...files.keys()], [...emitted.map((p) => p.persona + ".md"), "skill-scout.md"].sort());
  assert.ok(emitted.length >= 17, "the roster holds the base personas plus security-red, security-blue and verifier");
  for (const [name, bytes] of files) {
    const r = validateAgent(bytes.toString("utf8"));
    assert.equal(r.ok, true, name + " must pass the agent contract; problems: " + r.problems.join("; "));
    assert.ok(!bytes.includes("\r"), name + " has LF line endings");
  }
  for (const id of ["security-red", "security-blue", "verifier"]) assert.ok(files.has(id + ".md"), id + " is emitted");
});

test("an agent keeps the persona's own mandate, expertise, evidence contract and anti-behaviors", () => {
  const agents = generateAgents(repo);
  for (const p of emitted) {
    const agent = agents.get(p.persona + ".md").toString("utf8"), fm = frontmatter(agent).fields;
    assert.equal(fm.name, p.persona);
    assert.equal(JSON.parse(fm.description), p.description, p.persona + " carries the persona's description");
    assert.deepEqual([toolsOf(agent), fm.model, fm.effort], [p.tools, p.model, p.effort], p.persona + " carries the persona's tools, model and effort");
    for (const part of ["Title and mandate", "Expertise", "Evidence contract", "Anti-behaviors", "Reasoning"]) {
      const body = section(p.text, part);
      assert.ok(body && body.trim(), p.persona + " persona has a section: " + part);
      assert.ok(agent.includes(body.trimEnd()), p.persona + " agent keeps the persona's section verbatim: " + part);
    }
    for (const name of [...p.floor, ...p.specific]) assert.ok(agent.includes("\n- " + name + "\n"), p.persona + " agent names the anti-behavior " + name);
    assert.ok(p.floor.length === 5 && p.specific.length > 0, p.persona + " declares the shared floor and its own layer");
    assert.ok(agent.includes("\nanchors: " + p.anchors + "\n"), p.persona + " agent carries the anchors line");
  }
});

test("least privilege by construction: no agent lists the Agent tool, and no reviewer, architect or verifier lists Edit or Write", () => {
  const agents = generateAgents(repo);
  for (const [name, bytes] of agents) {
    assert.ok(!toolsOf(bytes.toString("utf8")).some((tool) => /^(Agent|Task)\b/.test(tool)), name + " must not list the Agent tool");
  }
  const judges = emitted.filter((p) => ["red", "trust-and-safety", "code-review", "architect", "verify"].includes(p.swarm));
  for (const id of ["qa-test-lead", "security-red", "sprint-architect", "tech-lead-architect", "trust-safety-architect", "verifier"]) {
    assert.ok(judges.some((p) => p.persona === id), id + " is one of the review, architect and verify seats this test covers");
  }
  for (const p of judges) {
    const tools = toolsOf(agents.get(p.persona + ".md").toString("utf8"));
    assert.ok(!tools.some((tool) => /Edit|Write/.test(tool)), p.persona + " (" + p.swarm + ") must not list Edit or Write, got: " + tools.join(", "));
    assert.ok(tools.includes("Read"), p.persona + " can read what it judges");
  }
});

test("a controller-only persona is never emitted", () => {
  const conductor = roster.find((p) => p.persona === "fable-conductor");
  assert.ok(conductor && conductor.controllerOnly, "the conductor is in the roster and marked [CONTROLLER-ONLY]");
  const agents = generateAgents(repo);
  for (const p of roster.filter((x) => x.controllerOnly)) assert.equal(agents.has(p.persona + ".md"), false, p.persona + " has no agent file");
  assert.equal(existsSync(join(repo, "agents", "fable-conductor.md")), false, "none is committed either");
});

test("two runs give identical bytes, and a hand-written agent is copied unchanged", (t) => {
  const root = copyOf(t, { agents: false });
  assert.equal(run(root).status, 0);
  const first = bytesOf(join(root, "agents"));
  assert.equal(run(root).status, 0);
  sameBytes(first, bytesOf(join(root, "agents")));
  sameBytes(first, new Map([...generateAgents(repo)].sort(([a], [b]) => (a < b ? -1 : 1))));
  assert.ok(first.get("skill-scout.md").equals(readFileSync(join(repo, "references", "agents", "skill-scout.md"))));
});

test("--check passes on the committed agents/ folder and writes nothing", () => {
  const before = bytesOf(join(repo, "agents"));
  const out = run("--check");
  assert.equal(out.status, 0, "agents/ has drifted from its sources; run node scripts/emit-agents.mjs\n" + out.stdout + out.stderr);
  assert.deepEqual(checkAgents(repo), []);
  sameBytes(before, bytesOf(join(repo, "agents")));
});

test("--check fails when a persona header is changed, and leaves the stale file as it was", (t) => {
  const root = copyOf(t);
  const persona = join(root, "references", "personas", "fullstack-engineer.md"), agent = join(root, "agents", "fullstack-engineer.md");
  const text = readFileSync(persona, "utf8"), changed = text.replace(/\ndescription: Dispatch to build/, "\ndescription: Dispatch to construct");
  assert.notEqual(changed, text, "the fixture has the description line");
  writeFileSync(persona, changed);
  const stale = readFileSync(agent);
  const out = run("--check", root);
  assert.equal(out.status, 1, out.stdout + out.stderr);
  assert.match(out.stderr, /differs from what its source generates: agents\/fullstack-engineer\.md/);
  assert.ok(readFileSync(agent).equals(stale), "--check writes nothing");
  assert.equal(run(root).status, 0, "a plain run regenerates it");
  assert.equal(run("--check", root).status, 0);
  assert.match(readFileSync(agent, "utf8"), /Dispatch to construct/);
});

test("--check fails when a generated file is edited by hand", (t) => {
  const root = copyOf(t);
  const agent = join(root, "agents", "verifier.md");
  writeFileSync(agent, readFileSync(agent, "utf8") + "\nOne more rule, added by hand.\n");
  const out = run("--check", root);
  assert.equal(out.status, 1, out.stdout + out.stderr);
  assert.match(out.stderr, /differs from what its source generates: agents\/verifier\.md/);
});

test("--check fails when a file is missing or an extra file is added", (t) => {
  const root = copyOf(t);
  rmSync(join(root, "agents", "security-red.md"));
  writeFileSync(join(root, "agents", "README.md"), "# not an agent\n");
  const out = run("--check", root);
  assert.equal(out.status, 1, out.stdout + out.stderr);
  assert.match(out.stderr, /missing: agents\/security-red\.md/);
  assert.match(out.stderr, /should not be there: agents\/README\.md/);
});

test("a plain run reports a stray file and never deletes it", (t) => {
  const root = copyOf(t);
  const stray = join(root, "agents", "my-own-agent.md");
  writeFileSync(stray, "someone's work\n");
  const out = run(root);
  assert.equal(out.status, 1, out.stdout + out.stderr);
  assert.match(out.stderr, /should not be there: agents\/my-own-agent\.md/);
  assert.equal(readFileSync(stray, "utf8"), "someone's work\n");
});

test("the emitter refuses a roster persona it cannot turn into an agent, and a name two sources claim", (t) => {
  let root = copyOf(t);
  const persona = join(root, "references", "personas", "verifier.md");
  writeFileSync(persona, readFileSync(persona, "utf8").replace(/\nmodel:[^\n]*/, ""));
  let out = run(root);
  assert.equal(out.status, 1, out.stdout + out.stderr);
  assert.match(out.stderr, /references\/personas\/verifier\.md cannot become an agent: .*missing model/);
  root = copyOf(t);
  writeFileSync(join(root, "references", "agents", "verifier.md"), readFileSync(join(root, "references", "agents", "skill-scout.md")));
  out = run(root);
  assert.equal(out.status, 1, out.stdout + out.stderr);
  assert.match(out.stderr, /two sources would write agents\/verifier\.md/);
});
