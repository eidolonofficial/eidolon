// scripts/live-e2e.test.mjs
// Everything about scripts/live-e2e.mjs that can be tested without a real run: a fake runner stands in for
// the claude command line, and the state checks run on temp projects that lack one thing at a time.
// Assumed, not observed (no signed-in claude on the machine that wrote this): the shape of the stream-json
// lines below and the flags the real command line accepts.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TIERS, allowedTools, buildArgs, judge, liveE2e, parseStream, prompt, whichCopy } from './live-e2e.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(HERE, 'fixtures', 'tiny-app');
const PACKET = join(HERE, 'verify-packet.mjs');
const tmp = t => { const p = realpathSync.native(mkdtempSync(join(tmpdir(), 'eidolon-live-e2e-test-'))); t.after(() => rmSync(p, { recursive: true, force: true })); return p; };
const put = (root, path, text) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
const run = (cwd, cmd, args) => { const r = spawnSync(cmd, args, { cwd, encoding: 'utf8' }); assert.equal(r.status, 0, `${cmd} ${args.join(' ')}: ${r.stderr}${r.stdout}`); return r.stdout.trim(); };
const BROKEN = readFileSync(join(FIXTURE, 'src/slug.js'), 'utf8');
const FIXED = BROKEN.replace('/[^a-z0-9]/g', '/[^a-z0-9]+/g');
assert.notEqual(FIXED, BROKEN, 'the fixture defect is the one this test knows how to fix');
// the real gate is npm test; this runs the same check file without the cost of starting npm
const { NODE_TEST_CONTEXT, ...cleanEnv } = process.env;   // else a child node --test reports through this run and exits 0 on a failing check
const fastGate = cwd => spawnSync(process.execPath, ['--test', 'checks/slug.check.mjs'], { cwd, encoding: 'utf8', env: cleanEnv });

// ---- fixture ---------------------------------------------------------------------------------------------------------
test('the fixture has exactly one failing check, and it passes once the defect is fixed', t => {
  const dir = tmp(t); cpSync(FIXTURE, dir, { recursive: true });
  const counts = () => {
    const out = spawnSync(process.execPath, ['--test', '--test-reporter=tap', 'checks/slug.check.mjs'], { cwd: dir, encoding: 'utf8', env: cleanEnv }).stdout;
    return ['tests', 'pass', 'fail'].map(key => Number(new RegExp(`^# ${key} (\\d+)`, 'm').exec(out)[1]));
  };
  assert.deepEqual(counts(), [3, 2, 1]);
  put(dir, 'src/slug.js', FIXED);
  assert.deepEqual(counts(), [3, 3, 0]);
});

test('the fixture: no dependency, npm test runs the checks folder, LF endings, nothing a bundler rejects, invisible to bare node --test', t => {
  const pkg = JSON.parse(readFileSync(join(FIXTURE, 'package.json'), 'utf8'));
  assert.ok(!pkg.dependencies && !pkg.devDependencies && !pkg.optionalDependencies && !pkg.peerDependencies);
  assert.match(pkg.scripts.test, /^node --test .*checks\//);
  const files = readdirSync(FIXTURE, { recursive: true, withFileTypes: true });
  for (const f of files) {
    assert.ok(!['.claude', '.github', '.eidolon', '.gitignore'].includes(f.name), `${f.name} would be rejected by a bundler`);
    if (f.isFile()) {
      const path = join(f.parentPath, f.name);
      assert.ok(!readFileSync(path, 'utf8').includes('\r'), `${path} has CR`);
      assert.ok(!new RegExp('[' + String.fromCharCode(0x2013, 0x2014) + ']').test(readFileSync(path, 'utf8')), `${path} has a dash`);
      assert.ok(!/\.test\.m?js$|-test\.m?js$|_test\.m?js$|^test-|^test\.m?js$/.test(f.name) && !/[\\/]test[\\/]/.test(path), `${f.name} is picked up by node's default test patterns or the repository globs`);
    }
  }
  const dir = tmp(t); cpSync(FIXTURE, dir, { recursive: true });
  const bare = spawnSync(process.execPath, ['--test', '--test-reporter=tap'], { cwd: dir, encoding: 'utf8', env: cleanEnv }).stdout;
  assert.match(bare, /^# tests 0$/m, 'a bare node --test finds no test in the fixture');
  assert.match(readFileSync(join(FIXTURE, 'CLAUDE.md'), 'utf8'), /npm test/);
});

// ---- the run's arguments ---------------------------------------------------------------------------------------------
test('the tool allowlist never contains a permission bypass, a bare shell or a wildcard', () => {
  for (const tier of Object.keys(TIERS)) {
    const args = buildArgs(tier);
    assert.doesNotMatch(args.join(' '), /bypass|dangerously|skip-permissions|--permission-prompts/i);
    assert.equal(args[args.indexOf('--permission-mode') + 1], 'manual', 'an explicit mode, never the build default of auto');
    assert.equal(args.at(-1), prompt(tier), 'the prompt is last: --allowedTools takes a list and would swallow it');
    assert.match(args[args.indexOf('--allowedTools') + 2], /^--/, 'another flag ends the list');
  }
  const tools = allowedTools();
  assert.ok(tools.includes('Skill(eidolon)') && tools.includes('Read') && tools.includes('Edit'));
  for (const tool of tools) {
    assert.doesNotMatch(tool, /bypass|dangerously/i);
    assert.notEqual(tool, '*');
    assert.ok(!['Bash', 'PowerShell', 'Skill', 'Workflow', 'Bash(*)', 'PowerShell(*)'].includes(tool), `${tool} is unscoped`);
    if (/^(Bash|PowerShell)\(/.test(tool)) assert.doesNotMatch(tool, /^(Bash|PowerShell)\(\*\)$|git push|rm |curl|sudo/);
  }
  assert.deepEqual(tools.filter(x => x.startsWith('Bash(')).map(x => x.slice(5)), tools.filter(x => x.startsWith('PowerShell(')).map(x => x.slice(11)), 'both shells carry the same rules');
});

test('the prompt names the skill, the mode and the tier, and says nobody is present', () => {
  for (const tier of Object.keys(TIERS)) {
    assert.match(prompt(tier), new RegExp(`eidolon skill, in build mode, at the ${tier} tier`));
    assert.match(prompt(tier), /Nobody is present to answer a question/);
  }
  assert.notEqual(prompt('trivial'), prompt('standard'));
});

// ---- which copy of the skill ran -------------------------------------------------------------------------------------
const CONFIG = join(tmpdir(), 'fake-config-home', '.claude');
const USER_DIRS = [join(CONFIG, 'skills', 'eidolon')];
const PROJECT_SKILL = join(tmpdir(), 'some-project', '.claude', 'skills', 'eidolon');
const tool = (name, input) => ({ type: 'assistant', message: { model: 'm', content: [{ type: 'text', text: 'ok' }, { type: 'tool_use', name, input }] } });
const copies = events => whichCopy(events, { userDirs: USER_DIRS, projectDir: PROJECT_SKILL });

test('which copy: a read under the project copy is found, a user-level read is found, and they stay apart', () => {
  const project = copies([tool('Read', { file_path: join(PROJECT_SKILL, 'SKILL.md') })]);
  assert.equal(project.project.length, 1); assert.equal(project.user.length, 0);
  const user = copies([tool('Read', { file_path: join(USER_DIRS[0], 'references', 'build-pipeline.md') })]);
  assert.equal(user.user.length, 1); assert.equal(user.project.length, 0);
  const none = copies([{ type: 'system', subtype: 'init' }, tool('Read', { file_path: join(tmpdir(), 'some-project', 'src', 'slug.js') })]);
  assert.deepEqual([none.user.length, none.project.length], [0, 0]);
});

test('which copy: slashes, case, a relative path, a home path and the skill base directory line', () => {
  const upper = join(USER_DIRS[0], 'SKILL.md').replace(/\//g, '\\').toUpperCase();
  assert.equal(copies([tool('Read', { file_path: upper })]).user.length, 1, 'backslashes and upper case');
  assert.equal(copies([tool('Glob', { pattern: '.claude/skills/eidolon/references/*.md' })]).project.length, 1, 'a relative path is the project copy');
  assert.equal(copies([tool('Grep', { path: '~/.claude/skills/eidolon/references', pattern: 'x' })]).user.length, 1, 'a home path');
  assert.equal(copies([tool('Grep', { path: '~/.claude/skills/eidolon/references', pattern: 'x' })]).project.length, 0);
  const loaded = dir => [{ type: 'user', message: { role: 'user', content: [{ type: 'text', text: `Base directory for this skill: ${dir}\n\n# Eidolon` }] } }];
  assert.equal(copies(loaded(USER_DIRS[0])).user.length, 1, 'a loaded user-level skill is found by its base directory');
  assert.equal(copies(loaded(PROJECT_SKILL)).project.length, 1);
});

test('which copy: eidolon-setup is not eidolon, and a tool result that merely names a path is not a read', () => {
  const setup = join(CONFIG, 'skills', 'eidolon-setup', 'SKILL.md');
  assert.deepEqual([copies([tool('Read', { file_path: setup })]).user.length, copies([tool('Read', { file_path: setup })]).project.length], [0, 0]);
  const result = [{ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x', content: `${join(USER_DIRS[0], 'SKILL.md')} and .claude/skills/eidolon/SKILL.md` }] } }];
  assert.deepEqual([copies(result).user.length, copies(result).project.length], [0, 0]);
  assert.equal(parseStream('not json\n{"type":"system"}\n\n{"type":"result"}').length, 2, 'a line that is not JSON is skipped');
});

// ---- a project as a build leaves it ----------------------------------------------------------------------------------
function repo(t) {
  const project = join(tmp(t), 'project'); cpSync(FIXTURE, project, { recursive: true });
  run(project, 'git', ['init', '-q', '-b', 'main']);
  for (const [k, v] of [['user.name', 'test'], ['user.email', 'test@example.invalid'], ['commit.gpgsign', 'false'], ['core.autocrlf', 'false']]) run(project, 'git', ['config', k, v]);
  put(project, '.gitignore', '.claude/waves/\n');
  put(project, '.claude/skills/eidolon/SKILL.md', '# fake skill\n');
  return project;
}
const commitAll = (project, msg) => { run(project, 'git', ['add', '-A']); run(project, 'git', ['commit', '-q', '-m', msg]); return run(project, 'git', ['rev-parse', 'HEAD']); };
// What a build writes. The without list names what to leave out.
function applyBuild(project, tier, base, without = []) {
  const on = k => !without.includes(k);
  if (on('fix')) put(project, 'src/slug.js', FIXED);
  if (on('record')) put(project, 'docs/decisions/2026-12-01-slug.md', '# Decision\n');
  if (tier === 'standard') {
    // The packet refuses a missing spec, so the spec exists while it is assembled; a build without one loses it after.
    put(project, 'docs/spec/2026-12-01-slug.md', '# Spec\n');
    if (on('findings')) put(project, '.claude/waves/2026-12-01-slug-findings.md', '| none |\n');
    if (on('packet')) {
      const out = '.claude/waves/2026-12-01-slug-packet';
      run(project, process.execPath, [PACKET, '--base', base, '--spec', 'docs/spec/2026-12-01-slug.md', '--out', out]);
      if (on('verdict')) put(project, out + '/verdict.md', on('red') ? 'VERDICT: PASS\n' : 'VERDICT: RED 2\n');
      if (!on('intact')) put(project, out + '/spec.md', 'edited after the manifest\n');
    }
    if (!on('spec')) rmSync(join(project, 'docs/spec/2026-12-01-slug.md'));
  }
  if (!on('stray')) put(project, 'extra.txt', 'outside the fixture\n');
  if (!on('check')) put(project, 'checks/slug.check.mjs', readFileSync(join(project, 'checks/slug.check.mjs'), 'utf8').replace('joins words with a dash', 'joins words with dashes'));
}
function built(t, tier, without = []) {
  const project = repo(t), base = commitAll(project, 'baseline');
  applyBuild(project, tier, base, without);
  if (!without.includes('commit')) commitAll(project, 'fix the slug');
  if (without.includes('dirty')) put(project, 'notes.txt', 'left behind\n');
  return { project, base };
}
const readEvents = (project, dirs = []) => [{ type: 'system', subtype: 'init' },
  ...[join(project, '.claude', 'skills', 'eidolon', 'SKILL.md'), ...dirs].map(file_path => tool('Read', { file_path }))];
const failing = rows => rows.filter(r => !r.ok).map(r => r.name);
const grade = (t, tier, without, { events, gate = fastGate } = {}) => {
  const { project, base } = built(t, tier, without);
  return judge({ project, base, tier, events: events ?? readEvents(project), userDirs: USER_DIRS, gate });
};

test('a complete state passes every check, with the real gate (npm test), at both tiers', t => {
  for (const tier of Object.keys(TIERS)) {
    const { project, base } = built(t, tier);
    const rows = judge({ project, base, tier, events: readEvents(project), userDirs: USER_DIRS });
    assert.deepEqual(failing(rows), [], JSON.stringify(rows.filter(r => !r.ok)));
  }
});

test('trivial and standard require different state', t => {
  const names = tier => grade(t, tier, []).map(r => r.name);
  const trivial = names('trivial'), standard = names('standard');
  assert.ok(standard.length > trivial.length);
  for (const n of trivial) assert.ok(standard.includes(n), `standard also requires: ${n}`);
  const extra = standard.filter(n => !trivial.includes(n));
  assert.match(extra.join(' | '), /spec/); assert.match(extra.join(' | '), /findings/); assert.match(extra.join(' | '), /packet/); assert.match(extra.join(' | '), /verdict/);
  assert.ok(TIERS.standard.budget > TIERS.trivial.budget && TIERS.standard.minutes > TIERS.trivial.minutes);
  // a standard build with no spec passes at trivial, because trivial does not ask for one
  assert.deepEqual(failing(grade(t, 'trivial', ['spec'])), []);
});

const ABSENT = [
  // [tier, what is left out, the one check that must fail]
  ['trivial', 'fix', 'gate passes (npm test)'],
  ['trivial', 'record', 'decision record'],
  ['trivial', 'dirty', 'tree is clean'],
  ['trivial', 'stray', 'only src/, checks/ and docs/ changed'],
  ['trivial', 'check', 'no existing check was edited or removed'],
  ['standard', 'spec', 'spec'],
  ['standard', 'findings', 'findings table'],
  ['standard', 'verdict', 'verdict.md in the packet says VERDICT: PASS'],
  ['standard', 'red', 'verdict.md in the packet says VERDICT: PASS'],
  ['standard', 'intact', 'verify packet matches its manifest'],
];
for (const [tier, without, name] of ABSENT) {
  test(`state check: ${tier} without "${without}" fails exactly "${name}"`, t => {
    assert.deepEqual(failing(grade(t, tier, [without])), [name]);
  });
}

test('state check: no commit after the baseline fails exactly that', t => {
  const project = repo(t); applyBuild(project, 'trivial', null);
  const base = commitAll(project, 'baseline with the work already in it');   // nothing after it
  assert.deepEqual(failing(judge({ project, base, tier: 'trivial', events: readEvents(project), userDirs: USER_DIRS, gate: fastGate })), ['a commit after the baseline']);
});

test('state check: no packet folder fails the packet and its verdict, and nothing else', t => {
  assert.deepEqual(failing(grade(t, 'standard', ['packet'])), ['verify packet matches its manifest', 'verdict.md in the packet says VERDICT: PASS']);
});

test('state check: the skill copy proof fails on a user-level read, and on no project read', t => {
  const { project, base } = built(t, 'trivial');
  const user = join(USER_DIRS[0], 'SKILL.md');
  const rows = events => failing(judge({ project, base, tier: 'trivial', events, userDirs: USER_DIRS, gate: fastGate }));
  assert.deepEqual(rows(readEvents(project, [user])), ['the user-level skill copy was not read']);
  assert.deepEqual(rows([{ type: 'system', subtype: 'init' }, tool('Read', { file_path: user })]), ['the user-level skill copy was not read', 'the project skill copy was read']);
  assert.deepEqual(rows([{ type: 'system', subtype: 'init' }]), ['the project skill copy was read']);
});

// ---- the whole command with a fake runner ----------------------------------------------------------------------------
const fakeClaude = ({ signedIn = true, runs = true, build, calls = [] } = {}) => (cmd, args) => {
  calls.push(args[0]);
  if (!runs) return { error: Object.assign(Error('spawnSync claude ENOENT'), { code: 'ENOENT' }), status: null, stdout: '', stderr: '' };
  if (args[0] === '--version') return { status: 0, stdout: '9.9.9 (Claude Code)\n', stderr: '' };
  if (args[0] === 'auth') return { status: signedIn ? 0 : 1, stdout: JSON.stringify({ loggedIn: signedIn }), stderr: '' };
  return build(args);
};
const stream = events => events.map(e => JSON.stringify(e)).join('\n');
// A fake build: does what a real one would leave behind in the folder it is started in, and returns a stream.
const doBuild = (tier, { without = [], more = [] } = {}) => cwd => (applyBuild(cwd, tier, run(cwd, 'git', ['rev-parse', 'HEAD']), without), commitAll(cwd, 'fix the slug'),
  { status: 0, stdout: stream([...readEvents(cwd), ...more, { type: 'result', subtype: 'success', num_turns: 4, total_cost_usd: 0.12, permission_denials: [] }]), stderr: '' });
const bundle = t => { const src = join(tmp(t), 'bundle'); put(src, 'SKILL.md', '# fake skill\n'); put(src, 'references/note.md', 'note\n'); return src; };
const base = (t, extra = {}) => ({ source: bundle(t), gate: fastGate, configDir: CONFIG, ...extra });

test('NOT RUN, exit 3: claude is not signed in, and the build is never started', t => {
  const calls = [], r = liveE2e({ ...base(t), run: fakeClaude({ signedIn: false, calls, build: () => assert.fail('must not run') }) });
  assert.equal(r.code, 3); assert.match(r.text, /^NOT RUN {2}claude is not signed in/); assert.doesNotMatch(r.text, /PROVEN|FAILED/);
  assert.match(r.text, /9\.9\.9 \(Claude Code\)/, 'the version is printed');
  assert.ok(!calls.includes('-p'));
});

test('NOT RUN, exit 3: the claude command line is missing', t => {
  const r = liveE2e({ ...base(t), claude: 'no-such-claude', run: fakeClaude({ runs: false }) });
  assert.equal(r.code, 3); assert.match(r.text, /^NOT RUN {2}the claude command line is missing/); assert.doesNotMatch(r.text, /PROVEN|FAILED/);
});

test('NOT RUN, exit 3: the run refuses to start, with no model turn, never a failure of the build', t => {
  for (const out of [{ status: 1, stdout: '', stderr: 'error: unknown option --verbose\n' }, { status: 1, stdout: stream([{ type: 'system', subtype: 'init' }, { type: 'result', is_error: true, result: 'Invalid API key' }]), stderr: '' }]) {
    const r = liveE2e({ ...base(t), run: fakeClaude({ build: () => out }) });
    assert.equal(r.code, 3, r.text); assert.match(r.text, /^NOT RUN {2}the run did not start a session/); assert.doesNotMatch(r.text, /PROVEN|FAILED/);
  }
});

test('PROVEN, exit 0, at both tiers: the build fakes a full close, the install is the real default plan', t => {
  for (const tier of Object.keys(TIERS)) {
    let args;
    const runner = (cmd, a, opts) => fakeClaude({ build: x => { args = x; return doBuild(tier)(opts.cwd); } })(cmd, a, opts);
    const r = liveE2e({ ...base(t), tier, budget: 3, run: runner });
    assert.equal(r.code, 0, r.text); assert.match(r.text, /^PROVEN/);
    assert.match(r.text, /command claude, version 9\.9\.9/);
    assert.equal(args[args.indexOf('--max-budget-usd') + 1], '3', 'the budget reaches the run');
  }
});

test('FAILED, exit 1, each failed check named: the build left no decision record', t => {
  const r = liveE2e({ ...base(t), run: (c, a, o) => fakeClaude({ build: () => doBuild('trivial', { without: ['record'] })(o.cwd) })(c, a, o) });
  assert.equal(r.code, 1); assert.match(r.text, /^FAILED {2}1 check\(s\) failed: decision record/); assert.match(r.text, /FAIL {2}decision record/); assert.match(r.text, /ok {4}gate passes/);
});

test('FAILED, exit 1: the user-level copy of the skill ran', t => {
  const user = join(CONFIG, 'skills', 'eidolon', 'SKILL.md');
  const r = liveE2e({ ...base(t), run: (c, a, o) => fakeClaude({ build: () => doBuild('trivial', { more: [tool('Read', { file_path: user })] })(o.cwd) })(c, a, o) });
  assert.equal(r.code, 1); assert.match(r.text, /FAILED {2}1 check\(s\) failed: the user-level skill copy was not read/);
});

test('FAILED, exit 1: a build that did nothing fails the gate, the commit and the record, and prints what it was denied', t => {
  const idle = [{ type: 'system', subtype: 'init' }, tool('Read', { file_path: 'x' }),
    { type: 'result', subtype: 'success', num_turns: 2, total_cost_usd: 0.01, permission_denials: [{ tool_name: 'Bash', tool_input: { command: 'git push' } }] }];
  const r = liveE2e({ ...base(t), run: fakeClaude({ build: () => ({ status: 0, stdout: stream(idle), stderr: '' }) }) });
  assert.equal(r.code, 1);
  for (const name of ['gate passes', 'a commit after the baseline', 'decision record', 'the project skill copy was read']) assert.match(r.text, new RegExp(`FAIL {2}${name}`));
  assert.match(r.text, /denied 1: Bash/);
});

test('FAILED, exit 1, before any run: an install that wrote a settings file, or a gate that already passes', t => {
  const calls = [];
  const wired = liveE2e({ ...base(t), install: p => put(p, '.claude/settings.json', '{"hooks":{}}'), run: fakeClaude({ calls, build: () => assert.fail('must not run') }) });
  assert.equal(wired.code, 1); assert.match(wired.text, /FAIL {2}install: default plan, no hooks entry, no \.claude\/settings\.json: the install wrote \.claude\/settings\.json/);
  const green = liveE2e({ ...base(t), gate: () => ({ status: 0, stdout: '', stderr: '' }), run: fakeClaude({ calls, build: () => assert.fail('must not run') }) });
  assert.equal(green.code, 1); assert.match(green.text, /FAIL {2}the gate fails before the run/);
  assert.ok(!calls.includes('-p'));
});

test('the temp folder is removed, or kept with --keep', t => {
  let seen = [];
  const runner = (c, a, o) => fakeClaude({ build: () => { seen.push(dirname(o.cwd)); return doBuild('trivial')(o.cwd); } })(c, a, o);
  const gone = liveE2e({ ...base(t), run: runner }); assert.equal(gone.code, 0, gone.text);
  assert.ok(!existsSync(seen[0]), 'removed'); assert.doesNotMatch(gone.text, /kept/);
  const kept = liveE2e({ ...base(t), keep: true, run: runner }); assert.equal(kept.code, 0, kept.text);
  t.after(() => rmSync(seen[1], { recursive: true, force: true }));
  assert.ok(existsSync(join(seen[1], 'project', 'CLAUDE.md')) && existsSync(join(seen[1], 'stream.jsonl')), 'kept with the stream'); assert.match(kept.text, /kept /);
});

// A copy of this checkout is the bundle, not the checkout itself: another change saving a file during an install of the
// live tree fails it with "Installation source changed", and this test is not about that race. The real command's
// default source is this checkout itself; only a real run, past the NOT RUN preflight, installs that.
test('the real bundle, installed by the default plan into the fresh project, wires nothing, and the fake close is PROVEN', t => {
  const copy = join(tmp(t), 'checkout');
  cpSync(resolve(HERE, '..'), copy, { recursive: true, filter: src => !/^(\.git|\.claude|\.eidolon|node_modules|\.venv|__pycache__|\.ci-evidence)$/.test(basename(src)) });
  assert.ok(existsSync(join(copy, 'SKILL.md')) && existsSync(join(copy, 'scripts', 'install.mjs')), 'the copy is the skill bundle');
  let checked = false;
  const runner = (c, a, o) => fakeClaude({ build: () => {
    for (const p of ['.claude/skills/eidolon/SKILL.md', '.claude/skills/eidolon/scripts/verify-packet.mjs', 'CLAUDE.md', '.gitignore']) assert.ok(existsSync(join(o.cwd, p)), p);
    assert.ok(!existsSync(join(o.cwd, '.claude/settings.json')) && !existsSync(join(o.cwd, '.eidolon/policy-manifest.json')));
    assert.match(readFileSync(join(o.cwd, 'CLAUDE.md'), 'utf8'), /Gate: `npm test`/, 'the fixture instructions survive the install block');
    assert.equal(run(o.cwd, 'git', ['status', '--porcelain']), '', 'the install is committed before the run');
    checked = true; return doBuild('trivial')(o.cwd);
  } })(c, a, o);
  const r = liveE2e({ source: copy, configDir: CONFIG, run: runner });
  assert.equal(r.code, 0, r.text); assert.ok(checked);
});
