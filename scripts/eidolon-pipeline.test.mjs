// scripts/eidolon-pipeline.test.mjs
// Runs workflows/eidolon-pipeline.js the way the Workflow runtime does: the script text becomes
// the body of an async function whose parameters are the runtime globals. Here the globals are
// fakes, so each test decides what every agent returns and reads back what the script did.
// The only text compiled here is that one file of this repository, never outside input.
//   node --test scripts/eidolon-pipeline.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SCRIPT = join(import.meta.dirname, '..', 'workflows', 'eidolon-pipeline.js');
const raw = readFileSync(SCRIPT, 'utf8');
const text = raw.replace(/\r\n/g, '\n'); // a Windows checkout may hand the file back with CRLF
const AsyncFunction = (async () => {}).constructor;
const compile = () => new AsyncFunction('args', 'agent', 'parallel', 'pipeline', 'phase', 'log', '__capture',
  text.replace('export const meta =', 'const meta = __capture.meta ='));

const tick = () => new Promise((resolve) => setImmediate(resolve));

// What each kind of agent reports when a test does not say otherwise. The kind is the label prefix.
const REPORTS = {
  build: { summary: 'parser fixed', files_changed: ['src/parse.js'], tests_written: ['src/parse.test.js'], red_then_green: true, evidence: 'npm test: 12 pass', not_done: [], central_claim: 'the last row is kept' },
  gate: { pass: true, summary: 'all checks pass', failing: [], output_tail: 'ok' },
  review: { verdict: 'clean', findings: [] },
  fix: { addressed: ['parser drops the last row'], files_changed: ['src/parse.js'], notes: 'ok' },
  verify: { verdict: 'all resolved', findings: [] },
};
const RED = { pass: false, summary: '2 checks fail', failing: ['parse.test'], output_tail: 'FAIL parse.test' };
const finding = (severity, title = 'parser drops the last row') =>
  ({ severity, title, file: 'src/parse.js', detail: 'off by one', evidence: 'src/parse.js:41' });

const baseArgs = (over = {}) => ({
  buildChains: [
    [{ key: 'a1', prompt: 'build a1' }, { key: 'a2', prompt: 'build a2' }],
    [{ key: 'b1', prompt: 'build b1' }],
  ],
  gatePrompt: 'GATE-PROMPT run every check',
  reviewContext: 'REVIEW-CONTEXT read only',
  lenses: [{ key: 'logic', focus: 'correctness of the change' }],
  ...over,
});
const BUILT = 3; // agents the build wave of baseArgs() starts
const BEFORE_FIX = BUILT + 2; // plus the gate and the one lens

// respond(call) returns undefined for the default report, null for an agent that was skipped or
// died, or its own report. It may throw, which the real agent() does on an agent error.
// A caller that expects a throw passes its own calls array, to read what started before it.
async function run(args, respond = () => undefined, calls = []) {
  const events = [], logs = [], phases = [], capture = {};
  const agent = async (prompt, opts = {}) => {
    const call = { prompt, opts, label: String(opts.label), kind: String(opts.label).split(':')[0] };
    calls.push(call);
    events.push('start ' + call.label);
    await tick();
    try {
      const answer = await respond(call);
      return answer === undefined ? structuredClone(REPORTS[call.kind]) : answer;
    } finally {
      events.push('end ' + call.label);
    }
  };
  // Like the real one: takes functions, waits for all of them, never rejects, null for a throw.
  const parallel = async (thunks) => {
    assert.ok(Array.isArray(thunks) && thunks.every((t) => typeof t === 'function'), 'parallel() takes an array of functions');
    return Promise.all(thunks.map(async (thunk) => { try { return await thunk(); } catch { return null; } }));
  };
  const pipeline = () => { throw new Error('the script does not use pipeline(); give this test a fake if that changes'); };
  const result = await compile()(args, agent, parallel, pipeline, (title) => phases.push(title), (message) => logs.push(String(message)), capture);
  assert.deepEqual(calls.filter((c) => !REPORTS[c.kind]).map((c) => c.label), [], 'every agent label has a kind this test knows');
  return { result, calls, events, logs, phases, meta: capture.meta, labels: calls.map((c) => c.label) };
}
const at = (events, event) => {
  const i = events.indexOf(event);
  assert.notEqual(i, -1, 'missing event: ' + event);
  return i;
};
const count = (labels, prefix) => labels.filter((l) => l.startsWith(prefix)).length;
// The stuck case: the gate stays red and the checker keeps the finding open.
const stuck = (c) => {
  if (c.kind === 'gate') return { ...RED };
  if (c.kind === 'review') return { verdict: 'blocked', findings: [finding('must-fix')] };
  if (c.kind === 'verify') return { verdict: 'still open', findings: [finding('must-fix')] };
};

test('a: green path returns GREEN; chains overlap and the steps of one chain run in order', async () => {
  const { result, events, labels, phases, calls } = await run(baseArgs(), async (c) => {
    if (c.label === 'build:a1') { await tick(); await tick(); } // a slow first step
  });
  assert.equal(result.status, 'GREEN');
  assert.deepEqual([...labels].sort(), ['build:a1', 'build:a2', 'build:b1', 'gate:full', 'review:logic']);
  const prompt = (label) => calls.find((c) => c.label === label).prompt;
  for (const key of ['a1', 'a2', 'b1']) assert.equal(prompt('build:' + key), 'build ' + key, 'a build agent gets its step prompt as written');
  assert.equal(prompt('gate:full'), 'GATE-PROMPT run every check');
  assert.match(prompt('review:logic'), /REVIEW-CONTEXT read only/, 'a lens gets the shared review context');
  assert.match(prompt('review:logic'), /correctness of the change/, 'a lens gets its own focus');
  assert.ok(at(events, 'end build:a1') < at(events, 'start build:a2'), 'a2 starts only after a1 has finished');
  assert.ok(at(events, 'start build:b1') < at(events, 'end build:a1'), 'chain b starts while chain a is on its first step');
  for (const key of ['a2', 'b1']) assert.ok(at(events, 'end build:' + key) < at(events, 'start gate:full'), 'the gate waits for every chain');
  assert.ok(at(events, 'end gate:full') < at(events, 'start review:logic'), 'the lenses start after the gate');
  assert.deepEqual(phases.slice(0, 3), ['Build', 'Gate', 'Review']);

  assert.deepEqual(Object.keys(result).sort(), ['build', 'errors', 'finalGate', 'fixRounds', 'mustFixCount', 'reviews', 'status', 'unresolved']);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.build.map((c) => c.failed), [false, false]);
  assert.deepEqual(result.build.map((c) => c.steps.map((s) => s.key)), [['a1', 'a2'], ['b1']]);
  assert.deepEqual(result.build[0].steps[1].report, REPORTS.build);
  assert.deepEqual(result.finalGate, REPORTS.gate);
  assert.deepEqual(result.reviews, [{ lens: 'logic', verdict: 'clean', findings: [] }]);
  assert.equal(result.mustFixCount, 0);
  assert.deepEqual(result.fixRounds, []);
  assert.deepEqual(result.unresolved, []);
});

test('a: should-fix and note findings are reported and do not start the fix loop', async () => {
  const findings = [finding('should-fix'), finding('note', 'rename a variable')];
  const { result, labels } = await run(baseArgs(), (c) => (c.kind === 'review' ? { verdict: 'minor', findings } : undefined));
  assert.equal(result.status, 'GREEN');
  assert.equal(count(labels, 'fix:'), 0);
  assert.equal(result.mustFixCount, 0);
  assert.deepEqual(result.reviews[0].findings, findings);
});

test('b: a red gate plus a must-fix finding runs exactly two fix rounds, then surfaces RED', async () => {
  const { result, labels, calls, logs } = await run(baseArgs({ fixFence: 'FIX-FENCE stay in src/' }), stuck);
  assert.equal(result.status, 'RED-SURFACE-TO-CONTROLLER');
  assert.deepEqual(labels.slice(BEFORE_FIX),
    ['fix:round-1', 'gate:after-fix-1', 'verify:round-1', 'fix:round-2', 'gate:after-fix-2', 'verify:round-2'],
    'each round is fix, gate again, check; no third fix agent is started');
  assert.equal(calls.length, BEFORE_FIX + 6);
  assert.equal(result.fixRounds.length, 2);
  assert.deepEqual(result.fixRounds.map((r) => [r.round, r.gatePass, r.stillOpen.length]), [[1, false, 1], [2, false, 1]]);
  assert.deepEqual(result.fixRounds[0].fix, REPORTS.fix);
  assert.equal(result.mustFixCount, 1);
  assert.deepEqual(result.finalGate, RED);
  assert.deepEqual(result.unresolved.map((u) => u.lens).sort(), ['gate', 'verify'], 'the open finding and the red gate, once each');
  assert.ok(result.unresolved.some((u) => u.title === 'parser drops the last row'));
  assert.ok(logs.some((l) => /controller/i.test(l)), 'the stop at the bound is logged');

  const byLabel = (label) => calls.find((c) => c.label === label);
  const fix = byLabel('fix:round-1').prompt;
  assert.match(fix, /FIX-FENCE stay in src\//, 'the fixer gets the fence');
  assert.match(fix, /parser drops the last row/, 'the fixer gets the finding');
  assert.match(fix, /"lens": "logic"/, 'the finding names the lens that raised it');
  assert.match(fix, /2 checks fail/, 'the fixer gets the gate summary');
  assert.match(fix, /parse\.test/, 'the fixer gets the failing checks');
  assert.equal(byLabel('gate:after-fix-1').prompt, 'GATE-PROMPT run every check', 'the same gate runs again');
  const verify = byLabel('verify:round-1').prompt;
  assert.match(verify, /REVIEW-CONTEXT read only/);
  assert.match(verify, /parser drops the last row/);
  assert.doesNotMatch(verify, /\(gate\)/, 'the gate run decides the gate; the checker gets review findings only');
});

test('b: maxFixRounds defaults to 2, is capped at 2, and may be lowered', async () => {
  for (const [asked, rounds] of [[undefined, 2], [null, 2], [5, 2], [2, 2], [1, 1], [0, 0]]) {
    const { result, labels, logs } = await run(baseArgs({ maxFixRounds: asked }), stuck);
    assert.equal(count(labels, 'fix:'), rounds, `maxFixRounds ${asked} starts ${rounds} fix agent(s)`);
    assert.equal(result.fixRounds.length, rounds);
    assert.equal(result.status, 'RED-SURFACE-TO-CONTROLLER');
    assert.equal(logs.some((l) => /capped/.test(l)), asked > 2, 'a cap is logged when it applies, and only then');
  }
});

test('c: a fix that resolves in round 1 ends GREEN after one round', async () => {
  const { result, labels } = await run(baseArgs(), (c) => {
    if (c.label === 'gate:full') return { ...RED };
    if (c.kind === 'review') return { verdict: 'blocked', findings: [finding('must-fix')] };
  });
  assert.equal(result.status, 'GREEN');
  assert.deepEqual(labels.slice(BEFORE_FIX), ['fix:round-1', 'gate:after-fix-1', 'verify:round-1']);
  assert.deepEqual(result.fixRounds.map((r) => [r.round, r.gatePass, r.stillOpen.length]), [[1, true, 0]]);
  assert.deepEqual(result.unresolved, []);
  assert.equal(result.finalGate.pass, true);
  assert.equal(result.mustFixCount, 1);
});

test('c: a checker that returns only notes or should-fix findings resolves the round, and they stay visible', async () => {
  const note = finding('note', 'rename a variable');
  const soft = finding('should-fix', 'name the magic number');
  const { result, labels, logs } = await run(baseArgs(), (c) => {
    if (c.kind === 'review') return { verdict: 'blocked', findings: [finding('must-fix')] };
    if (c.kind === 'verify') return { verdict: 'resolved, with remarks', findings: [note, soft] };
  });
  assert.equal(result.status, 'GREEN', 'only a must-fix finding keeps a round open');
  assert.deepEqual(labels.slice(BEFORE_FIX), ['fix:round-1', 'gate:after-fix-1', 'verify:round-1'], 'no second round for a note');
  assert.deepEqual(result.fixRounds.map((r) => [r.round, r.gatePass, r.stillOpen.length]), [[1, true, 0]]);
  assert.deepEqual(result.unresolved, []);
  assert.deepEqual(result.fixRounds[0].otherFindings, [{ ...note, lens: 'verify' }, { ...soft, lens: 'verify' }], 'recorded on the round, under the lens that raised them');
  for (const f of [note, soft]) assert.ok(logs.some((l) => l.includes(f.title) && l.includes(f.severity)), `${f.severity} finding "${f.title}" is logged`);
});

test('c: a checker that returns a note beside a must-fix keeps only the must-fix open, and only it goes to the next fixer', async () => {
  const note = finding('note', 'rename a variable');
  const { result, calls } = await run(baseArgs(), (c) => {
    if (c.kind === 'gate') return { ...RED };
    if (c.kind === 'review') return { verdict: 'blocked', findings: [finding('must-fix')] };
    if (c.kind === 'verify') return { verdict: 'still open', findings: [note, finding('must-fix')] };
  });
  assert.equal(result.status, 'RED-SURFACE-TO-CONTROLLER');
  assert.deepEqual(result.fixRounds.map((r) => [r.stillOpen.map((f) => f.severity), r.otherFindings.length]), [[['must-fix'], 1], [['must-fix'], 1]]);
  assert.doesNotMatch(calls.find((c) => c.label === 'fix:round-2').prompt, /rename a variable/, 'a note is not handed to the fixer as must-fix');
  assert.deepEqual(result.unresolved.map((u) => u.title).sort(), ['full gate red after fix round 2', 'parser drops the last row']);
});

test('c: a red gate with no review finding is fixed and judged by the gate alone', async () => {
  const { result, labels } = await run(baseArgs(), (c) => (c.label === 'gate:full' ? { ...RED } : undefined));
  assert.equal(result.status, 'GREEN');
  assert.deepEqual(labels.slice(BEFORE_FIX), ['fix:round-1', 'gate:after-fix-1'], 'no checker starts with nothing to check');
  assert.equal(result.fixRounds.length, 1);
});

test('d: bad args throw before any agent starts, naming what is required and what was received', async () => {
  const good = baseArgs();
  const without = (key) => { const copy = { ...good }; delete copy[key]; return copy; };
  const bad = [
    undefined, null, 42, [], 'not json', '[]', {},
    without('buildChains'), without('gatePrompt'), without('reviewContext'), without('lenses'),
    { ...good, buildChains: 'x' }, { ...good, buildChains: ['x'] },
    { ...good, buildChains: [[{ key: 'a1' }]] }, { ...good, buildChains: [[{ prompt: 'p' }]] }, { ...good, buildChains: [[null]] },
    { ...good, gatePrompt: '  ' }, { ...good, reviewContext: 7 },
    { ...good, lenses: {} }, { ...good, lenses: [{ key: 'logic' }] }, { ...good, lenses: [{ focus: 'f' }] },
    { ...good, maxFixRounds: '2' }, { ...good, maxFixRounds: 1.5 }, { ...good, maxFixRounds: -1 },
    { ...good, fixFence: {} },
  ];
  for (const args of bad) {
    const started = [];
    await assert.rejects(run(args, undefined, started), (e) => {
      assert.ok(e instanceof Error);
      for (const name of ['buildChains', 'gatePrompt', 'reviewContext', 'lenses']) assert.ok(e.message.includes(name), `the message names ${name}`);
      assert.match(e.message, /Received: /);
      return true;
    }, 'args: ' + JSON.stringify(args));
    assert.deepEqual(started.map((c) => c.label), [], 'no agent starts on bad args: ' + JSON.stringify(args));
  }
  await assert.rejects(run({ gatePrompt: 'g', surprise: 1 }), /Received: an object with keys \["gatePrompt","surprise"\]/);
  await assert.rejects(run(undefined), /Received: undefined/);
  await assert.rejects(run('not json'), /Received: a string that is not a JSON object/);
  await assert.rejects(run(without('lenses')), /Problems: lenses is missing or not an array\./, 'only the missing field is a problem');
  await assert.rejects(run({ ...good, buildChains: [[{ key: 'a1', prompt: 'p' }, { key: 'a2' }]] }), /buildChains\[0\]\[1\]/, 'a bad step is named by position');
});

test('d: an unknown top-level key is rejected by name before any agent starts; worktrees is one', async () => {
  // Everything else in these args is valid, so the unknown key is the only reason to refuse.
  const cases = [
    [baseArgs({ surprise: 1 }), 'surprise'],
    [baseArgs({ worktrees: true }), 'worktrees'],
    [baseArgs({ worktrees: false }), 'worktrees'],
    [JSON.stringify(baseArgs({ worktrees: true })), 'worktrees'],
  ];
  for (const [args, key] of cases) {
    const started = [];
    await assert.rejects(run(args, undefined, started), (e) => {
      assert.ok(e instanceof Error);
      // Received: lists every key, so the key must be named as a problem, not only listed there.
      assert.match(e.message, new RegExp(`Problems: unknown key "${key}"\\. Received: `), 'the unknown key is the one problem, by name');
      for (const name of ['buildChains', 'gatePrompt', 'reviewContext', 'lenses']) assert.ok(e.message.includes(name), `the message names ${name}`);
      return true;
    }, 'args: ' + JSON.stringify(args));
    assert.deepEqual(started.map((c) => c.label), [], `no agent starts with ${key} in args`);
  }
  await assert.rejects(run({ gatePrompt: 'g', surprise: 1 }), /Problems: [^.]*unknown key "surprise"/, 'named beside the missing fields too');
});

test('e: args given as a JSON string run the same pipeline', async () => {
  const { result, labels } = await run(JSON.stringify(baseArgs()));
  assert.equal(result.status, 'GREEN');
  assert.deepEqual([...labels].sort(), ['build:a1', 'build:a2', 'build:b1', 'gate:full', 'review:logic']);
  assert.deepEqual(result.build.map((c) => c.steps.map((s) => s.key)), [['a1', 'a2'], ['b1']]);
});

test('e: no build chains or no lenses is a valid run: the gate still decides', async () => {
  const reviewOnly = await run(baseArgs({ buildChains: [] }));
  assert.deepEqual(reviewOnly.labels, ['gate:full', 'review:logic']);
  assert.equal(reviewOnly.result.status, 'GREEN');
  const gateOnly = await run(baseArgs({ buildChains: [], lenses: [] }), (c) => (c.kind === 'gate' ? { ...RED } : undefined));
  assert.deepEqual(gateOnly.labels, ['gate:full', 'fix:round-1', 'gate:after-fix-1', 'fix:round-2', 'gate:after-fix-2']);
  assert.equal(gateOnly.result.status, 'RED-SURFACE-TO-CONTROLLER');
  assert.match(gateOnly.result.unresolved[0].title, /red after fix round 2/);
});

test('f: a review that returns nothing is logged by lens, keeps the run RED, and findings keep their own lens', async () => {
  const lenses = [{ key: 'style', focus: 'naming' }, { key: 'logic', focus: 'correctness' }, { key: 'perf', focus: 'hot paths' }];
  const { result, logs, calls, labels } = await run(baseArgs({ lenses }), (c) => {
    if (c.label === 'review:style') return null; // skipped, or died after retries
    if (c.label === 'review:perf') throw new Error('agent error');
    if (c.label === 'review:logic') return { verdict: 'blocked', findings: [finding('must-fix')] };
  });
  assert.equal(count(labels, 'review:'), 3, 'every lens was started');
  assert.deepEqual(result.reviews.map((r) => r.lens), ['logic'], 'only the lens that reported is in reviews, under its own key');
  assert.ok(logs.some((l) => l.includes('style')), 'the lens that returned null is named in a log line');
  assert.ok(logs.some((l) => l.includes('perf')), 'the lens that threw is named in a log line');
  assert.deepEqual(result.errors, [{ label: 'review:perf', message: 'agent error' }], 'the thrown message is kept for the controller');
  assert.match(calls.find((c) => c.label === 'fix:round-1').prompt, /"lens": "logic"/, 'the finding is not credited to a silent lens');
  assert.equal(result.mustFixCount, 1);
  assert.deepEqual(result.unresolved.map((u) => u.title), ['lens style returned no report', 'lens perf returned no report'],
    'the fix resolved the finding, but two lenses never reviewed the change');
  assert.equal(result.status, 'RED-SURFACE-TO-CONTROLLER', 'GREEN needs every lens to have reported');
});

test('seats pass agentType, model and effort to every gate run, the fixer and the checker, and to nothing else', async () => {
  const seats = { gate: { agentType: 'verifier', model: 'opus' }, fixer: { agentType: 'fullstack-engineer', effort: 'high' }, checker: { agentType: 'verifier' } };
  const { calls } = await run(baseArgs({ seats }), stuck);
  const opts = (prefix) => calls.filter((c) => c.label.startsWith(prefix)).map((c) => c.opts);
  for (const o of opts('gate:')) { assert.equal(o.agentType, 'verifier'); assert.equal(o.model, 'opus'); assert.equal(o.effort, undefined); }
  for (const o of opts('fix:')) { assert.equal(o.agentType, 'fullstack-engineer'); assert.equal(o.effort, 'high'); assert.equal(o.model, undefined); }
  for (const o of opts('verify:')) assert.equal(o.agentType, 'verifier');
  for (const o of [...opts('build:'), ...opts('review:')]) assert.ok(!('agentType' in o) && !('model' in o), 'a seat never leaks to a build step or a lens');
  assert.equal(opts('gate:').length, 3, 'the first gate and both gates after a fix round are seated');
  const plain = await run(baseArgs(), stuck);
  for (const c of plain.calls.filter((x) => /^(gate|fix|verify):/.test(x.label))) assert.ok(!('agentType' in c.opts) && !('model' in c.opts), 'without seats they inherit');
});

test('a seat persona goes in front of that seat prompt only, and never reaches a lens', async () => {
  const seats = { gate: { persona: 'PERSONA-GATE' }, fixer: { persona: 'PERSONA-FIXER' }, checker: { persona: 'PERSONA-CHECKER' } };
  const { calls } = await run(baseArgs({ seats }), stuck);
  const prompts = (prefix) => calls.filter((c) => c.label.startsWith(prefix)).map((c) => c.prompt);
  for (const p of prompts('gate:')) assert.ok(p.startsWith('PERSONA-GATE\n\nGATE-PROMPT'), 'every gate run starts with its persona');
  for (const p of prompts('fix:')) assert.ok(p.startsWith('PERSONA-FIXER\n\n'), 'the fixer starts with its persona');
  for (const p of prompts('verify:')) assert.ok(p.startsWith('PERSONA-CHECKER\n\nREVIEW-CONTEXT'), 'the checker starts with its persona, then the shared context');
  for (const p of [...prompts('review:'), ...prompts('build:')]) assert.ok(!/PERSONA-/.test(p), 'no seat persona reaches a lens or a build step');
  for (const c of calls) assert.ok(!('persona' in c.opts), 'persona is prompt text, never an agent() option');
});

test('seats are checked before any agent starts: unknown seat, unknown key, a value that is not text', async () => {
  for (const [seats, pattern] of [
    [{ judge: { agentType: 'verifier' } }, /unknown seat "judge"/],
    [{ gate: { role: 'verifier' } }, /unknown key "role" in seats\.gate/],
    [{ checker: { persona: 7 } }, /seats\.checker\.persona is not text/],
    [{ fixer: { model: 3 } }, /seats\.fixer\.model is not text/],
    [{ checker: 'verifier' }, /seats\.checker is not an object/],
    [['verifier'], /seats is not an object/],
  ]) {
    const calls = [];
    await assert.rejects(run(baseArgs({ seats }), undefined, calls), pattern);
    assert.equal(calls.length, 0, 'no agent started for ' + JSON.stringify(seats));
  }
});

test('an agent that throws outside parallel() loses nothing: the gate, the fixer and the checker', async () => {
  const gateThrows = await run(baseArgs(), (c) => { if (c.label === 'gate:full') throw new Error('gate died'); });
  assert.equal(gateThrows.result.status, 'RED-SURFACE-TO-CONTROLLER');
  assert.deepEqual(gateThrows.result.build.map((ch) => ch.failed), [false, false], 'the build reports are still there');
  assert.deepEqual(gateThrows.result.reviews.map((r) => r.lens), ['logic'], 'the lenses still ran and reported');
  assert.deepEqual(gateThrows.result.errors, [{ label: 'gate:full', message: 'gate died' }]);

  const fixerThrows = await run(baseArgs(), (c) => { if (c.label.startsWith('fix:')) throw new Error('fixer died'); return stuck(c); });
  assert.equal(fixerThrows.result.fixRounds.length, 2, 'a fixer that throws still spends its round');
  assert.equal(fixerThrows.result.errors.filter((e) => e.message === 'fixer died').length, 2);
  assert.equal(fixerThrows.result.status, 'RED-SURFACE-TO-CONTROLLER');

  const checkerThrows = await run(baseArgs(), (c) => {
    if (c.label.startsWith('verify:')) throw new Error('checker died');
    if (c.kind === 'review') return { verdict: 'blocked', findings: [finding('must-fix')] };
  });
  assert.deepEqual(checkerThrows.result.unresolved.map((u) => u.title), ['parser drops the last row'], 'the finding stays open');
  assert.ok(checkerThrows.result.errors.some((e) => e.label === 'verify:round-1' && e.message === 'checker died'));
});

test('a build step reports the brief contract and nothing else', async () => {
  const { calls } = await run(baseArgs());
  const schema = calls.find((c) => c.label === 'build:a1').opts.schema;
  assert.deepEqual(schema.required, ['summary', 'files_changed', 'tests_written', 'red_then_green', 'evidence', 'not_done', 'central_claim']);
  assert.deepEqual(Object.keys(schema.properties), schema.required);
});

test('model, effort and agentType pass through only when given; a security lens gets effort high', async () => {
  const { calls } = await run(baseArgs({
    buildChains: [[{ key: 'tuned', prompt: 'p', model: 'model-x', effort: 'max', agentType: 'builder' }, { key: 'plain', prompt: 'p' }]],
    lenses: [
      { key: 'security', focus: 'the change' },
      { key: 'flows', focus: 'the login and auth flows' },
      { key: 'trust', focus: 'the change', effort: 'low' },
      { key: 'docs', focus: 'the wording' },
      { key: 'tuned', focus: 'the wording', model: 'model-y', effort: 'medium', agentType: 'reviewer' },
    ],
  }), stuck);
  const tuning = (label) => {
    const { model, effort, agentType } = calls.find((c) => c.label === label).opts;
    return { model, effort, agentType };
  };
  const has = (label, key) => key in calls.find((c) => c.label === label).opts;
  assert.deepEqual(tuning('build:tuned'), { model: 'model-x', effort: 'max', agentType: 'builder' });
  assert.deepEqual(tuning('review:tuned'), { model: 'model-y', effort: 'medium', agentType: 'reviewer' });
  assert.equal(tuning('review:security').effort, 'high', 'matched on the lens key');
  assert.equal(tuning('review:flows').effort, 'high', 'matched on the lens focus');
  assert.equal(tuning('review:trust').effort, 'low', 'the effort a lens gives wins');
  for (const key of ['model', 'effort', 'agentType']) {
    assert.equal(has('build:plain', key), false, `an untuned step passes no ${key}`);
    assert.equal(has('review:docs', key), false, `an untuned lens passes no ${key}`);
    for (const c of calls.filter((x) => ['gate', 'fix', 'verify'].includes(x.kind))) assert.equal(key in c.opts, false, `${c.label} inherits ${key} from the session`);
  }
  assert.equal(has('review:security', 'model'), false, 'the security rule sets effort only');
});

test('a lens gets effort high for every auth word, and not for authored, author or authorship', async () => {
  // An underscore is part of a word to a regex, but a lens about auth_token or user_auth is still about auth; so is a
  // camelCase name, OAuth, authorize and unauthorized.
  const yes = ['auth', 'Auth', 'the auth flow', 'auth-flow', 'login/auth', 'authn', 'authz', 'authentication', 'authorization', 'Authorization header',
    'auth_token', 'user_auth', 'auth_check', 'authz_policy', 'authentication_flow', '(auth)',
    'OAuth flow', 'authenticate users', 'authorize the request', 'authorized', 'unauthorized access', 'authorisation', 'userAuth middleware',
    'AuthToken', 'auth0', 'authorizations'];
  const no = ['authored', 'who authored this', 'author', 'the author notes', 'coauthored', 'authors', 'authorship', 'authored_by', 'the wording'];
  const lenses = [...yes, ...no].map((focus, i) => ({ key: 'lens' + i, focus }));
  const { calls } = await run(baseArgs({ lenses }));
  const effortOf = (focus) => calls.find((c) => c.label === 'review:lens' + [...yes, ...no].indexOf(focus)).opts.effort;
  for (const focus of yes) assert.equal(effortOf(focus), 'high', `"${focus}" is a security lens`);
  for (const focus of no) assert.equal(effortOf(focus), undefined, `"${focus}" is not a security lens`);
  const keyed = await run(baseArgs({ lenses: [{ key: 'authz-check', focus: 'the wording' }, { key: 'authored-by', focus: 'the wording' }] }));
  assert.equal(keyed.calls.find((c) => c.label === 'review:authz-check').opts.effort, 'high', 'matched on the key too');
  assert.equal('effort' in keyed.calls.find((c) => c.label === 'review:authored-by').opts, false);
});

// The gate, the lenses and the fixer run in the caller's tree, so a build agent isolated in its
// own worktree would write where none of them looks.
test('every agent runs in the caller tree: no call asks for isolation, whatever a step or a lens carries', async () => {
  const { calls } = await run(baseArgs({
    buildChains: [[{ key: 'a1', prompt: 'p', isolation: 'worktree' }], [{ key: 'b1', prompt: 'p' }]],
    lenses: [{ key: 'logic', focus: 'correctness', isolation: 'worktree' }],
  }), stuck);
  assert.deepEqual([...new Set(calls.map((c) => c.kind))].sort(), ['build', 'fix', 'gate', 'review', 'verify'], 'the run started every kind of agent');
  for (const c of calls) assert.equal('isolation' in c.opts, false, c.label);
});

test('a build step that returns nothing fails its chain, stops it, and keeps the result RED', async () => {
  for (const dead of [() => null, () => { throw new Error('agent error'); }]) {
    const { result, labels, logs } = await run(baseArgs(), (c) => (c.label === 'build:a1' ? dead() : undefined));
    assert.equal(labels.includes('build:a2'), false, 'the step after the dead one does not start');
    assert.deepEqual(result.build.map((c) => c.failed), [true, false], 'the other chain is not touched');
    assert.equal(result.build[0].stoppedAt, 'a1');
    assert.deepEqual(result.build[0].steps, [{ key: 'a1', report: null }, { key: 'a2', report: null }]);
    assert.deepEqual(result.build[1].steps, [{ key: 'b1', report: REPORTS.build }]);
    assert.ok(logs.some((l) => l.includes('a1') && l.includes('a2')), 'the log names the dead step and the step that did not run');
    assert.ok(labels.includes('gate:full') && labels.includes('review:logic'), 'the gate and the lenses still run');
    assert.equal(result.finalGate.pass, true);
    assert.equal(result.status, 'RED-SURFACE-TO-CONTROLLER', 'a green gate beside a dead build step is not GREEN');
    assert.deepEqual(result.unresolved.map((u) => u.lens), ['build']);
    assert.match(result.unresolved[0].title, /a1/);
    assert.equal(count(labels, 'fix:'), 0, 'a dead build step is for the controller, not for a fixer');
  }
});

test('a gate that returns nothing counts as not passing and goes to the controller, not to a fixer', async () => {
  const { result, labels, logs } = await run(baseArgs(), (c) => (c.kind === 'gate' ? null : undefined));
  assert.equal(result.status, 'RED-SURFACE-TO-CONTROLLER');
  assert.equal(result.finalGate, null);
  assert.equal(count(labels, 'fix:'), 0, 'a fixer has nothing to act on');
  assert.deepEqual(result.unresolved.map((u) => u.lens), ['gate']);
  assert.match(result.unresolved[0].title, /no report/);
  assert.ok(logs.some((l) => /gate/i.test(l) && /no report/.test(l)));
});

test('a later gate run replaces a gate that returned nothing', async () => {
  const withFinding = (gateAfterFix) => (c) => {
    if (c.label === 'gate:full') return null;
    if (c.label === 'gate:after-fix-1') return gateAfterFix;
    if (c.kind === 'review') return { verdict: 'blocked', findings: [finding('must-fix')] };
  };
  const healed = await run(baseArgs(), withFinding(undefined));
  assert.deepEqual(healed.labels.slice(BEFORE_FIX), ['fix:round-1', 'gate:after-fix-1', 'verify:round-1']);
  assert.doesNotMatch(healed.calls.find((c) => c.label === 'fix:round-1').prompt, /\(gate\)/, 'the fixer is not handed a gate with no report');
  assert.equal(healed.result.status, 'GREEN');

  const lost = await run(baseArgs(), withFinding(null));
  assert.deepEqual(lost.labels.slice(BEFORE_FIX), ['fix:round-1', 'gate:after-fix-1', 'verify:round-1'], 'the finding is resolved, so no second round');
  assert.equal(lost.result.fixRounds[0].gatePass, false);
  assert.equal(lost.result.status, 'RED-SURFACE-TO-CONTROLLER');
  assert.match(lost.result.unresolved[0].title, /no report after fix round 1/);
});

test('a checker that returns nothing keeps its findings open; a fixer that returns nothing still counts as a round', async () => {
  const { result, labels, logs } = await run(baseArgs(), (c) => {
    if (c.kind === 'review') return { verdict: 'blocked', findings: [finding('must-fix')] };
    if (c.kind === 'verify' || c.kind === 'fix') return null;
  });
  assert.deepEqual(labels.slice(BEFORE_FIX),
    ['fix:round-1', 'gate:after-fix-1', 'verify:round-1', 'fix:round-2', 'gate:after-fix-2', 'verify:round-2'],
    'the gate and the checker still run after a dead fixer, and the bound still holds');
  assert.deepEqual(result.fixRounds.map((r) => [r.fix, r.gatePass, r.stillOpen.length]), [[null, true, 1], [null, true, 1]]);
  assert.equal(result.status, 'RED-SURFACE-TO-CONTROLLER', 'a green gate and a silent checker are not GREEN');
  assert.deepEqual(result.unresolved.map((u) => [u.title, u.lens]), [['parser drops the last row', 'logic']]);
  assert.ok(logs.some((l) => l.includes('verify:round-1')) && logs.some((l) => l.includes('fix:round-1')), 'both are logged');
});

test('every agent gets a label, a phase from meta, and a schema the runtime accepts; the gate report is generic', async () => {
  const { calls, phases, meta } = await run(baseArgs(), stuck);
  const titles = meta.phases.map((p) => p.title);
  for (const title of phases) assert.ok(titles.includes(title), `phase('${title}') is in meta.phases`);
  for (const c of calls) {
    assert.match(c.label, /^(build|gate|review|fix|verify):./);
    assert.ok(titles.includes(c.opts.phase), `${c.label} names a phase from meta`);
    const { schema } = c.opts;
    assert.equal(schema.type, 'object', `${c.label} schema has an object root`);
    for (const key of schema.required) assert.ok(key in schema.properties, `${c.label} requires ${key}, so it must be a property`);
  }
  const gate = calls.find((c) => c.label === 'gate:full').opts.schema;
  assert.deepEqual(gate.required, ['pass', 'summary', 'failing', 'output_tail']);
  assert.deepEqual(gate.properties, {
    pass: { type: 'boolean' },
    summary: { type: 'string' },
    failing: { type: 'array', items: { type: 'string' } },
    output_tail: { type: 'string' },
  });
  assert.deepEqual(calls.find((c) => c.label === 'gate:after-fix-1').opts.schema, gate, 'every gate run reports in the same shape');
});

test('g: meta comes first, is a pure literal, and lists every phase the script uses', async () => {
  assert.ok(raw.startsWith('export const meta = {'), 'the runtime needs meta as the first thing in the file');
  const { meta } = await run(baseArgs());
  assert.equal(meta.name, 'eidolon-pipeline');
  assert.ok(typeof meta.description === 'string' && meta.description.length > 0);
  assert.ok(Array.isArray(meta.phases) && meta.phases.length > 0);
  for (const p of meta.phases) assert.ok(typeof p.title === 'string' && p.title && typeof p.detail === 'string' && p.detail);

  const literal = text.slice('export const meta = '.length, text.indexOf('\n}\n') + 2);
  assert.doesNotMatch(literal, /[`(]|\.\.\.|\$\{/, 'no call, spread or template in meta');
  assert.deepEqual(new Function('return (' + literal + ')')(), meta, 'meta reads the same with no script around it');

  const titles = meta.phases.map((p) => p.title);
  const called = [...text.matchAll(/\bphase\(\s*'([^']+)'\s*\)/g)].map((m) => m[1]);
  const tagged = [...text.matchAll(/\bphase:\s*'([^']+)'/g)].map((m) => m[1]);
  assert.equal(text.match(/\bphase\(/g).length, called.length, 'every phase() call takes a plain string, so this test can read it');
  assert.equal(text.match(/\bphase:/g).length, tagged.length, 'every phase option is a plain string');
  assert.deepEqual([...new Set(called)].sort(), [...titles].sort(), 'phase() calls and meta.phases name the same titles');
  for (const title of tagged) assert.ok(titles.includes(title), `phase: '${title}' is in meta.phases`);
});

test('h: the script is plain JavaScript the runtime can replay', () => {
  assert.doesNotThrow(compile, 'the text parses as a plain JavaScript function body');
  const banned = {
    'Date.now': /Date\.now/,
    'Math.random': /Math\.random/,
    'new Date() with no argument': /new\s+Date\s*\(\s*\)/,
    'require(': /\brequire\s*\(/,
    'an import statement': /^\s*import[\s{*'"]/m,
    'a dynamic import': /\bimport\s*\(/,
    'a second export': /^\s*export\b(?! const meta = \{)/m,
    'a variable type annotation': /\b(?:const|let|var)\s+[\w$]+\s*:/,
    'a parameter type annotation': /\(\s*[\w$]+\??\s*:\s*(?:string|number|boolean|any|unknown|object)\b/,
    'a return type annotation': /\)\s*:\s*(?:string|number|boolean|void|any|unknown|Promise\s*<)/,
    'an interface or type declaration': /^\s*(?:interface\s+[\w$]+|type\s+[\w$]+\s*=)/m,
    'a type cast': /\bas\s+(?:const|any|unknown|string|number)\b/,
  };
  for (const [what, pattern] of Object.entries(banned)) assert.doesNotMatch(text, pattern, `the script must not contain ${what}`);
});

test('the port carries nothing dated, no source project name, no toolchain, no model name, and no long dash', () => {
  const banned = {
    'a date': /\b20\d\d-\d\d-\d\d\b/,
    'a name from the source project': /\bffr\b|fraud|forensic|bedrock/i,
    'a toolchain name': /vitest|\btsc\b|typecheck|\bnpm\b|pytest/i,
    'a model name': /\b(?:opus|sonnet|haiku|fable|claude)\b/i,
    'a user path': /\b[A-Za-z]:[\\/]|\/Users\/|\/home\//, // \b keeps "Items:\n" in a prompt from reading as a drive
  };
  for (const [what, pattern] of Object.entries(banned)) assert.doesNotMatch(text, pattern, `the script must not contain ${what}`);
  const longDash = new RegExp('[' + String.fromCharCode(0x2013, 0x2014) + ']'); // built from codes so this file holds neither
  assert.doesNotMatch(raw, longDash, 'no em or en dash in the script');
  assert.doesNotMatch(readFileSync(import.meta.filename, 'utf8'), longDash, 'no em or en dash in this test');
});
