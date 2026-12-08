// scripts/emit-agents.test.mjs
// The roster is runnable: every roster persona becomes an agent file that passes the agent
// contract, least privilege holds by construction, and --check catches every way agents/ can
// drift from its sources. Each mutation is tried on a throwaway copy, never on the repository.

import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { generateAgents, checkAgents } from "./emit-agents.mjs";
import { READ_ONLY_SWARMS, SWARMS, frontmatter, listsAgentTool, personaHeader, section, toolNames, validateAgent } from "./persona-lint.mjs";

const here = dirname(fileURLToPath(import.meta.url)), repo = join(here, "..");
const run = (...args) => spawnSync(process.execPath, [join(here, "emit-agents.mjs"), ...args], { encoding: "utf8" });
const lf = (path) => readFileSync(path, "utf8").replace(/\r\n/g, "\n");

// A throwaway checkout holding only what the emitter reads, plus the committed agents/ when asked.
function copyOf(t, { agents = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), "emit-agents-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const rel of ["references/personas", "references/persona-template.md", ...(agents ? ["agents"] : [])]) {
    cpSync(join(repo, rel), join(root, rel), { recursive: true });
  }
  return root;
}
// A hand-written agent, which the emitter copies byte for byte from references/agents/. The repository has held none
// since 0.3, when the skill scout left, so a test that needs one writes this sample into its own copy.
const SAMPLE = ["---", "name: sample-reader", "description: Reads one named file and returns its first line. A test fixture, never installed.",
  "tools: Read", "model: haiku", "effort: low", "---", "", "You read one file and return its first line.", "",
  "anchors: the brief that names the file.", "", "anti-behaviors:", "- Writing a file.", "- Reading a file the brief did not name.", "",
  "## Reasoning", "", "State the cause of each answer, name the falsifier, and cite the evidence: the file and the line.", "",
  "## Brief contract", "", "You receive one path. You return the first line of that file and nothing else.", ""].join("\n");
function handWritten(root, name = "sample-reader.md") {
  mkdirSync(join(root, "references", "agents"), { recursive: true });
  writeFileSync(join(root, "references", "agents", name), SAMPLE);
  return join(root, "references", "agents", name);
}
const bytesOf = (dir) => new Map(readdirSync(dir).sort().map((name) => [name, readFileSync(join(dir, name))]));
const sameBytes = (a, b) => assert.deepEqual([...a].map(([n, x]) => [n, x.toString("hex")]), [...b].map(([n, x]) => [n, x.toString("hex")]));
// One persona of a throwaway checkout with one part replaced; the fixture must hold the part.
function mutate(root, id, re, to) {
  const path = join(root, "references", "personas", id + ".md"), text = readFileSync(path, "utf8"), out = text.replace(re, to);
  assert.notEqual(out, text, id + " has a part for " + re);
  writeFileSync(path, out);
}

// The roster as the emitter sees it: every persona file in the folder but a house persona, by header.
const personaDir = join(repo, "references", "personas");
const roster = readdirSync(personaDir).filter((f) => f.endsWith(".md") && !/^README\.md$/i.test(f) && !/-primary\.md$/i.test(f))
  .map((f) => { const text = lf(join(personaDir, f)); return { text, ...personaHeader(text) }; });
const emitted = roster.filter((p) => !p.controllerOnly);
// Every tool name, in any spelling the host accepts for a tools value.
const toolsOf = (agentText) => toolNames(frontmatter(agentText).fields.tools);

// The seats that become agents. The roster is a decision, and a plugin manifest names each agent
// file, so a seat is added or dropped here on purpose and never by accident.
const ROSTER = ["backend-data-engineer", "devops-release-engineer", "devx-engineer", "documentation-architect",
  "frontend-engineer", "fullstack-engineer", "information-architect", "qa-test-lead", "security-blue", "security-red",
  "skill-author", "sprint-architect", "tech-lead-architect", "trust-safety-architect", "ux-interaction-designer", "verifier"];

test("generating into an empty folder writes one valid agent per roster persona, and the hand-written agents", (t) => {
  const root = copyOf(t, { agents: false });
  handWritten(root);
  const out = run(root);
  assert.equal(out.status, 0, out.stdout + out.stderr);
  const files = bytesOf(join(root, "agents"));
  assert.deepEqual(emitted.map((p) => p.persona).sort(), ROSTER, "the roster holds the base personas plus security-red, security-blue and verifier");
  assert.deepEqual([...files.keys()], [...ROSTER.map((id) => id + ".md"), "sample-reader.md"].sort());
  for (const [name, bytes] of files) {
    const r = validateAgent(bytes.toString("utf8"));
    assert.equal(r.ok, true, name + " must pass the agent contract; problems: " + r.problems.join("; "));
    assert.ok(!bytes.includes("\r"), name + " has LF line endings");
  }
  for (const id of ["security-red", "security-blue", "verifier"]) assert.ok(files.has(id + ".md"), id + " is emitted");
  // one project's hired expert is a worked example, never a roster seat: its body names that project's rules and tools
  assert.ok(existsSync(join(personaDir, "examples", "geospatial-viz-engineer.md")), "the geospatial hire is kept as an example");
  assert.equal(files.has("geospatial-viz-engineer.md"), false, "and no agent is emitted from the examples folder");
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

test("least privilege by construction: no agent lists the Agent tool, no read-only seat lists Edit or Write, and every building seat can edit and run", () => {
  const agents = generateAgents(repo);
  for (const [name, bytes] of agents) {
    assert.ok(!toolsOf(bytes.toString("utf8")).some((tool) => /^(Agent|Task)\b/.test(tool)), name + " must not list the Agent tool");
  }
  for (const p of emitted) assert.ok(SWARMS.includes(p.swarm), p.persona + " sits in a swarm the template lists, got: " + p.swarm);
  const judges = emitted.filter((p) => ["red", "trust-and-safety", "code-review", "architect", "verify"].includes(p.swarm));
  assert.deepEqual(judges.map((p) => p.persona), emitted.filter((p) => READ_ONLY_SWARMS.includes(p.swarm)).map((p) => p.persona), "the lint and this test agree on the read-only swarms");
  for (const id of ["qa-test-lead", "security-red", "sprint-architect", "tech-lead-architect", "trust-safety-architect", "verifier"]) {
    assert.ok(judges.some((p) => p.persona === id), id + " is one of the review, architect and verify seats this test covers");
  }
  for (const p of judges) {
    const tools = toolsOf(agents.get(p.persona + ".md").toString("utf8"));
    assert.ok(!tools.some((tool) => /Edit|Write/.test(tool)), p.persona + " (" + p.swarm + ") must not list Edit or Write, got: " + tools.join(", "));
    assert.ok(tools.includes("Read"), p.persona + " can read what it judges");
  }
  const builders = emitted.filter((p) => !judges.includes(p));
  assert.deepEqual([judges.length, builders.length], [6, 10], "six seats judge; the ten engineering, blue and ship seats build");
  for (const p of builders) {
    const tools = toolsOf(agents.get(p.persona + ".md").toString("utf8"));
    for (const tool of ["Read", "Edit", "Write", "Bash"]) assert.ok(tools.includes(tool), p.persona + " (" + p.swarm + ") builds, so it lists " + tool + ", got: " + tools.join(", "));
  }
  for (const p of emitted) {
    const agent = agents.get(p.persona + ".md").toString("utf8");
    assert.ok(toolsOf(agent).includes("Skill"), p.persona + " lists Skill, so it can reach the skills its Retooled loadout names");
    assert.ok(agent.includes("load one with the Skill tool"), p.persona + " is told how to reach its loadout");
  }
});

test("the Agent tool is seen in every spelling the host accepts, and a hand-written agent that lists it is not copied", (t) => {
  for (const [line, label] of [
    ["tools: WebSearch, WebFetch, Read, Agent", "a comma string"],
    ['tools: ["Agent", "WebSearch", "Read"]', "a quoted flow list"],
    ["tools: [Agent, WebSearch, Read]", "a flow list"],
    ["tools:\n  - Agent\n  - WebSearch\n  - Read", "a block list"],
    ["tools: Read, Agent(worker, researcher)", "an Agent entry with a pattern"],
    ["tools: [Read, Task]", "the legacy name of the tool"],
  ]) {
    const root = copyOf(t), sample = handWritten(root), before = bytesOf(join(root, "agents"));
    const text = readFileSync(sample, "utf8"), changed = text.replace(/^tools:.*$/m, line);
    assert.notEqual(changed, text, "the fixture has a tools line");
    writeFileSync(sample, changed);
    assert.ok(listsAgentTool(frontmatter(changed).fields.tools), label + " is seen");
    assert.ok(toolsOf(changed).some((tool) => /^(Agent|Task)\b/.test(tool)), label + " is seen by the check the roster test runs");
    for (const args of [[root], ["--check", root]]) {
      const out = run(...args);
      assert.equal(out.status, 1, label + " must be refused: " + out.stdout + out.stderr);
      assert.match(out.stderr, /references\/agents\/sample-reader\.md lists the Agent tool/);
    }
    sameBytes(before, bytesOf(join(root, "agents")));
  }
  assert.equal(listsAgentTool("Read, TaskStop, Bash(npm test *)"), false, "a tool whose name only starts the same way is not the Agent tool");
});

test("the emitter and --check refuse a persona that breaks least privilege, names an unknown swarm, a versioned model or a tool list it cannot read", (t) => {
  for (const [id, re, to, message] of [
    ["fullstack-engineer", /\ntools:[^\n]*/, "\ntools:    [Read, Edit, Write, Bash, Grep, Glob, Agent]", /must not list the Agent tool/],
    ["security-red", /\ntools:[^\n]*/, "\ntools:    [Read, Grep, Glob, Bash, Edit, Write]", /must not list Edit or Write: a red seat/],
    ["security-red", /\nswarm:[^\n]*/, "\nswarm:    review", /header swarm must be one of/],
    ["backend-data-engineer", /\nswarm:    engineering/, "", /header swarm must be one of/],
    ["verifier", /\nmodel:[^\n]*/, "\nmodel:    claude-example-1", /an alias, never a version/],
    ["fullstack-engineer", /\ntools:[^\n]*/, "\ntools:    [Read, Edti, Write, bash, Grep, Glob]", /tools names Edti, which is not a tool/],
    ["devx-engineer", /\ntools:[^\n]*/, "\ntools:\n  - Read\n  - Edit\n  - Bash", /never a block list/],
  ]) {
    const root = copyOf(t), before = bytesOf(join(root, "agents"));
    mutate(root, id, re, to);
    for (const args of [[root], ["--check", root]]) {
      const out = run(...args);
      assert.equal(out.status, 1, id + " with " + JSON.stringify(to) + " must be refused: " + out.stdout + out.stderr);
      assert.match(out.stderr, new RegExp("references/personas/" + id + "\\.md cannot become an agent: "));
      assert.match(out.stderr, message);
    }
    sameBytes(before, bytesOf(join(root, "agents")));
  }
});

test("the preamble defers to the persona's own triggers, routes every question through the controller, and holds a read-only seat to a scratch copy", () => {
  const agents = generateAgents(repo);
  for (const p of emitted) {
    const agent = agents.get(p.persona + ".md").toString("utf8");
    assert.ok(agent.includes("do what that trigger says, stop only where it says stop"), p.persona + " stops only where its own trigger says stop");
    assert.ok(!agent.includes("When an escalation trigger fires, stop and put it in your report"), p.persona + " is not told to stop on every trigger");
    assert.ok(agent.includes("You cannot ask the person anything"), p.persona + " routes a question, or a go it needs, through the controller");
    assert.equal(agent.includes("You have no Edit or Write tool"), READ_ONLY_SWARMS.includes(p.swarm), p.persona + " is told it is read-only exactly when it is");
    assert.ok(!agent.includes("Return each change you would make"), p.persona + " returns a change only where its contract asks for one");
  }
});

test("the verifier agent carries its own, narrower Brief contract; every other agent closes with the template's", () => {
  const agents = generateAgents(repo), template = section(lf(join(repo, "references", "persona-template.md")), "Brief contract").trim();
  for (const p of emitted) {
    const agent = agents.get(p.persona + ".md").toString("utf8"), own = section(p.text, "Brief contract");
    assert.equal((agent.match(/^## Brief contract$/gm) || []).length, 1, p.persona + " has exactly one Brief contract");
    if (own === null) assert.ok(agent.endsWith(template + "\n"), p.persona + " closes with the template's Brief contract");
    else assert.ok(agent.includes(own.trimEnd()) && !agent.includes("Every dispatch you receive carries"), p.persona + " keeps its own Brief contract and is not handed the template's");
  }
  assert.deepEqual(emitted.filter((p) => section(p.text, "Brief contract") !== null).map((p) => p.persona), ["verifier"], "only the cold-context verifier narrows its brief");
  const brief = section(agents.get("verifier.md").toString("utf8"), "Brief contract");
  const receives = brief.slice(brief.indexOf("\nreceives:"), brief.indexOf("\nnever_receives:"));
  assert.ok(receives.length > 0, "the verifier's brief lists what it receives, then what it never receives");
  for (const field of ["prior", "done_check", "persona"]) assert.ok(!new RegExp("^\\s*" + field + ":", "m").test(receives), "a verifier brief has no " + field + " field");
  for (const field of ["input", "base", "try"]) assert.ok(new RegExp("^\\s*" + field + ":", "m").test(receives), "a verifier brief has a " + field + " field");
  assert.match(brief, /\nnever_receives: a prior [^\n]*done_check/);
});

test("a controller-only persona is never emitted", () => {
  const conductor = roster.find((p) => p.persona === "fable-conductor");
  assert.ok(conductor && conductor.controllerOnly, "the conductor is in the roster and marked [CONTROLLER-ONLY]");
  const agents = generateAgents(repo);
  for (const p of roster.filter((x) => x.controllerOnly)) assert.equal(agents.has(p.persona + ".md"), false, p.persona + " has no agent file");
  assert.equal(existsSync(join(repo, "agents", "fable-conductor.md")), false, "none is committed either");
});

test("a house persona in the roster folder is skipped, by the name rule the lint uses", (t) => {
  const root = copyOf(t), house = join(root, "references", "personas", "shop-primary.md");
  cpSync(join(root, "references", "personas", "examples", "fraud-forensic-replay-primary.md"), house);
  assert.deepEqual([personaHeader(lf(house)).tools, personaHeader(lf(house)).model], [[], ""], "the house persona carries no runnable header");
  const before = bytesOf(join(root, "agents"));
  for (const args of [["--check", root], [root], ["--check", root]]) {
    const out = run(...args);
    assert.equal(out.status, 0, args.join(" ") + ": " + out.stdout + out.stderr);
  }
  sameBytes(before, bytesOf(join(root, "agents")));
  assert.equal(generateAgents(root).has(personaHeader(lf(house)).persona + ".md"), false, "and it has no agent file");
});

test("a project that hired an expert emits that agent with no template of its own", (t) => {
  const root = mkdtempSync(join(tmpdir(), "emit-agents-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const examples = join(personaDir, "examples");
  mkdirSync(join(root, "references", "personas"), { recursive: true });
  cpSync(join(examples, "payments-cardholder-data-engineer.md"), join(root, "references", "personas", "payments-cardholder-data-engineer.md"));
  cpSync(join(examples, "fraud-forensic-replay-primary.md"), join(root, "references", "personas", "shop-primary.md"));
  const out = run(root);
  assert.equal(out.status, 0, out.stdout + out.stderr);
  assert.deepEqual(readdirSync(join(root, "agents")), ["payments-cardholder-data-engineer.md"], "the hire is emitted, the house persona beside it is not");
  const agent = lf(join(root, "agents", "payments-cardholder-data-engineer.md"));
  const r = validateAgent(agent);
  assert.equal(r.ok, true, "problems: " + r.problems.join("; "));
  assert.ok(agent.endsWith(section(lf(join(repo, "references", "persona-template.md")), "Brief contract").trim() + "\n"), "the Brief contract comes from the template beside the script");
  assert.equal(run("--check", root).status, 0);
});

test("two runs give identical bytes, and a hand-written agent is copied unchanged", (t) => {
  const root = copyOf(t, { agents: false });
  assert.equal(run(root).status, 0);
  const first = bytesOf(join(root, "agents"));
  assert.equal(run(root).status, 0);
  sameBytes(first, bytesOf(join(root, "agents")));
  sameBytes(first, new Map([...generateAgents(repo)].sort(([a], [b]) => (a < b ? -1 : 1))));
  const sample = handWritten(root);
  assert.equal(run(root).status, 0);
  assert.ok(readFileSync(join(root, "agents", "sample-reader.md")).equals(readFileSync(sample)), "the copy is byte for byte");
  assert.equal(run("--check", root).status, 0);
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

test("an argument the emitter does not know is refused, and a mistyped --check writes nothing", (t) => {
  const root = copyOf(t);
  const agent = join(root, "agents", "verifier.md");
  writeFileSync(agent, readFileSync(agent, "utf8") + "\nOne more rule, added by hand.\n");
  const edited = bytesOf(join(root, "agents"));
  for (const args of [["--chekc", root], ["--check=true", root], ["--dry-run", root], ["-check", root], [root, "--fix"], ["--check", root, root]]) {
    const out = run(...args);
    assert.equal(out.status, 1, args.join(" ") + " must be refused: " + out.stdout + out.stderr);
    assert.match(out.stderr, /unknown argument: |more than one path given: /);
    assert.doesNotMatch(out.stdout, /PASS/);
    sameBytes(edited, bytesOf(join(root, "agents")));
  }
  assert.equal(run("--check", root).status, 1, "the real flag still sees the hand edit");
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

test("agents/ holds one file per agent and nothing else: a dotfile, another file type and a folder are each reported", (t) => {
  const root = copyOf(t), dir = join(root, "agents");
  writeFileSync(join(dir, ".gitignore"), "*\n");
  writeFileSync(join(dir, "notes.txt"), "not an agent\n");
  writeFileSync(join(dir, "verifier.md.bak"), "not an agent\n");
  mkdirSync(join(dir, "sub"));
  writeFileSync(join(dir, "sub", "extra.md"), "not an agent\n");
  mkdirSync(join(dir, ".eidolon"));
  const strays = [".eidolon", ".gitignore", "notes.txt", "sub", "verifier.md.bak"];
  for (const args of [["--check", root], [root]]) {
    const out = run(...args);
    assert.equal(out.status, 1, args.join(" ") + ": " + out.stdout + out.stderr);
    for (const name of strays) assert.ok(out.stderr.split(/\r?\n/).includes("  should not be there: agents/" + name), name + " is reported by " + args[0] + ": " + out.stderr);
  }
  assert.deepEqual(checkAgents(root), strays.map((name) => "should not be there: agents/" + name));
  for (const name of strays) assert.ok(existsSync(join(dir, name)), name + " is reported, never deleted");
});

test("--check reports every agent as missing when agents/ does not exist, and creates nothing", (t) => {
  const root = copyOf(t, { agents: false });
  const out = run("--check", root);
  assert.equal(out.status, 1, out.stdout + out.stderr);
  const want = ROSTER.map((id) => id + ".md").sort();
  assert.deepEqual(checkAgents(root).sort(), want.map((name) => "missing: agents/" + name));
  for (const name of want) assert.ok(out.stderr.includes("missing: agents/" + name), name + " is reported missing");
  assert.equal(existsSync(join(root, "agents")), false, "--check creates nothing");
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
  handWritten(root, "verifier.md");
  out = run(root);
  assert.equal(out.status, 1, out.stdout + out.stderr);
  assert.match(out.stderr, /two sources would write agents\/verifier\.md/);
});
