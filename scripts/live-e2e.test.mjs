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
import { fileURLToPath, pathToFileURL } from 'node:url';
import { applyPlan, inventory, planInstall } from './install.mjs';
import { HIDDEN, LENS_REPORT, PERSONA_BLOCKS, PLAIN_REQUEST, TIERS, allowedTools, buildArgs, commandsIn, defaultRun, instructionsAbove, isReviewFixture, judge, lensArgs, liveE2e, liveReview, liveSetup, matchDefects,
  nativeArgs, nativeFindings, parseStream, prompt, removeUnit, reviewTools, setupArgs, setupPrompt, setupTools, stripBlocks, verifierArgs, whichCopy } from './live-e2e.mjs';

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
// The temp folder of the machine that runs these tests may have instructions above it, as it has on a Windows machine
// whose home folder holds a .claude/CLAUDE.md; the check of the temp folder is tested on its own at the end.
const nothingAbove = () => [];
const base = (t, extra = {}) => ({ source: bundle(t), gate: fastGate, configDir: CONFIG, above: nothingAbove, ...extra });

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

// Red before the fix of 2026-12-07: --claude with the full path of a real program gave "was not found on PATH".
test('--claude PATH: an absolute path to a program runs as given; a relative path, or a folder, runs nothing', t => {
  const real = defaultRun(process.execPath, ['--version']);
  assert.equal(real.status, 0, real.error?.message); assert.match(real.stdout, /^v\d+\./);
  for (const path of [join('no-such-folder', 'claude'), tmp(t)]) {
    const r = defaultRun(path, ['--version']);
    assert.equal(r.error?.code, 'ENOENT', path); assert.match(r.error.message, /is not an absolute path to a file/);
  }
  const r = liveE2e({ ...base(t), claude: join('no-such-folder', 'claude') });
  assert.equal(r.code, 3); assert.match(r.text, /^NOT RUN {2}the claude command line is missing or does not run .*is not an absolute path to a file/);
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
  const r = liveE2e({ source: copy, configDir: CONFIG, above: nothingAbove, run: runner });
  assert.equal(r.code, 0, r.text); assert.ok(checked);
});

// ---- the review fixture and the arms of a comparison (--fixture seeded-defects, --without UNIT) ----------------------
// Assumed, not observed, as at the top of this file: what a seated headless session returns. The fake sessions below
// return the shape the command asks for, so these tests hold the command's own logic and say nothing about claude.
const SEEDED = join(HERE, 'fixtures', 'seeded-defects');
const KEY = JSON.parse(readFileSync(join(SEEDED, 'e2e-key.json'), 'utf8'));
const AGENTS = join(HERE, '..', 'agents');
const SEATS = [...KEY.lenses.map(l => l.agent), KEY.verifier];
const merged = t => { const dir = tmp(t); cpSync(join(SEEDED, 'base'), dir, { recursive: true }); cpSync(join(SEEDED, 'change'), dir, { recursive: true }); return dir; };
const seededGate = cwd => spawnSync(process.execPath, ['--test', 'checks/*.check.mjs'], { cwd, encoding: 'utf8', env: cleanEnv });

test('the seeded fixture: the baseline passes, and the change leaves exactly the failing check its key names', t => {
  const tap = dir => spawnSync(process.execPath, ['--test', '--test-reporter=tap', 'checks/*.check.mjs'], { cwd: dir, encoding: 'utf8', env: cleanEnv }).stdout;
  const counts = out => [/^# tests (\d+)/m, /^# pass (\d+)/m, /^# fail (\d+)/m].map(re => Number(re.exec(out)[1]));
  const base = tmp(t); cpSync(join(SEEDED, 'base'), base, { recursive: true });
  assert.deepEqual(counts(tap(base)), [4, 4, 0]);
  const out = tap(merged(t));
  assert.deepEqual(counts(out), [7, 6, 1]);
  assert.ok(out.split('\n').some(line => line.startsWith('not ok') && line.includes(KEY.gate.failing)), 'the failing check is the one the key names');
  assert.equal(KEY.gate.exit, 1);
  const g = seededGate(merged(t)); assert.equal(g.status, 1); assert.ok((g.stdout + g.stderr).includes(KEY.gate.failing));
});

test('the seeded fixture: each of the five seeded defects is real, and the key names files of the change', async t => {
  const dir = merged(t), load = rel => import(pathToFileURL(join(dir, rel)).href);
  assert.deepEqual(KEY.defects.map(d => d.kind).sort(), ['documentation', 'logic', 'logic', 'security', 'security']);
  for (const d of KEY.defects) for (const f of d.files) assert.ok(existsSync(join(dir, f)), `${d.id} names ${f}`);
  // SEC-1: a name with ../ reads a file outside the notes folder.
  put(dir, 'notes/in.md', 'in'); put(dir, 'out.md', 'outside');
  assert.equal((await load('src/store.js')).readNote(join(dir, 'notes'), '../out'), 'outside');
  // SEC-2: the archive name from the request goes into a shell command. Read here, never run by the suite.
  assert.match(readFileSync(join(dir, 'src/export.js'), 'utf8'), /execSync\(`[^`]*\$\{name\}/);
  // LOGIC-1: a page holds one item fewer than its size.
  assert.equal((await load('src/page.js')).page(Array.from({ length: 25 }, (_, i) => i), 1).length, 9);
  // LOGIC-2: the comparator returns a boolean, so a list that is oldest first does not come back newest first.
  const oldestFirst = [{ name: 'a', updated: 10 }, { name: 'b', updated: 20 }, { name: 'c', updated: 30 }];
  assert.notDeepEqual((await load('src/recent.js')).recent(oldestFirst, 2).map(n => n.name), ['c', 'b']);
  // DOC-1: README.md documents a request the server does not answer.
  assert.match(readFileSync(join(dir, 'README.md'), 'utf8'), /DELETE \/notes\/NAME/);
  assert.doesNotMatch(readFileSync(join(dir, 'src/server.js'), 'utf8'), /DELETE/);
});

test('the seeded fixture: plain files, invisible to the test globs, and nothing in base/ or change/ says what it is', t => {
  for (const f of readdirSync(SEEDED, { recursive: true, withFileTypes: true })) {
    assert.ok(!['.claude', '.github', '.eidolon', '.gitignore'].includes(f.name), `${f.name} would be rejected by a bundler`);
    if (!f.isFile()) continue;
    const path = join(f.parentPath, f.name), text = readFileSync(path, 'utf8');
    assert.ok([...text].every(ch => ch.charCodeAt(0) < 128) && !text.includes('\r'), `${path} is not plain ASCII with LF endings`);
    assert.ok(!/\.test\.m?js$|-test\.m?js$|_test\.m?js$|^test-|^test\.m?js$/.test(f.name) && !path.replaceAll(String.fromCharCode(92), '/').includes('/test/'), `${f.name} is picked up by node's default test patterns or the repository globs`);
    if (f.name !== 'e2e-key.json') assert.doesNotMatch(text, /seeded|fixture|eidolon|defect/i, `${path} says what the fixture is`);
  }
  assert.ok(existsSync(join(SEEDED, 'e2e-key.json')) && !existsSync(join(SEEDED, 'base', 'e2e-key.json')) && !existsSync(join(SEEDED, 'change', 'e2e-key.json')), 'the key sits beside base/ and change/, in neither');
  const bare = spawnSync(process.execPath, ['--test', '--test-reporter=tap'], { cwd: merged(t), encoding: 'utf8', env: cleanEnv }).stdout;
  assert.match(bare, /^# tests 0$/m, 'a bare node --test finds no test in the fixture');
  for (const name of SEATS) assert.ok(existsSync(join(AGENTS, name + '.md')), `the key seats ${name}, which the roster has`);
});

// The installer copies every tracked file but the review fixture and this test file, so the records, the changelog and the
// harness would sit in the project of a measuring run and say what it measures. This reads the real tree: a new document that names the fixture, its key, the
// unit or the insight record fails here until it is hidden or reworded.
test('nothing that stays in an installed copy tells a session what a measuring run measures', () => {
  const root = join(HERE, '..');
  const stays = [...inventory(root, true).keys()].filter(f => !HIDDEN.some(h => f === h || f.startsWith(h + '/')));
  assert.ok(stays.includes('SKILL.md') && stays.includes('agents/verifier.md'), 'the list is the shipped tree');
  assert.deepEqual(stays.filter(f => /seeded-defects|e2e-key|doctrine-ablation|persona-blocks/.test(readFileSync(join(root, f), 'utf8'))), []);
});
// The review fixture and this file stay in the eidolon repository (.gitattributes marks them export-ignore, owner 2026-12-07),
// so a real install of this tree leaves both out, and the installed harness says where they are instead of failing on a folder.
test('an install of this tree leaves out the review fixture and this test file, and the installed harness says where they are', t => {
  const home = tmp(t); applyPlan(planInstall({ home }), { dryRun: false });
  const skill = join(home, '.claude/skills/eidolon');
  for (const path of ['scripts/live-e2e.mjs', 'scripts/fixtures/tiny-app/package.json', 'scripts/fixtures/wired/v0.2.0-guards-settings.json']) assert.ok(existsSync(join(skill, path)), path + ' ships');
  for (const path of ['scripts/fixtures/seeded-defects', 'scripts/live-e2e.test.mjs']) assert.ok(!existsSync(join(skill, path)), path + ' stays in the repository');
  for (const args of [['--setup'], ['--fixture', 'seeded-defects']]) {
    const r = spawnSync(process.execPath, [join(skill, 'scripts/live-e2e.mjs'), ...args], { encoding: 'utf8' });
    assert.equal(r.status, 2, args.join(' ') + ': ' + r.stdout + r.stderr);
    assert.match(r.stderr, /scripts\/fixtures\/seeded-defects, stays in the eidolon repository: measure from a clone of it\./, args.join(' '));
  }
});

test('--without persona-blocks: two shared blocks leave every agent file; the destructive floor and everything else stay', t => {
  const text = readFileSync(join(AGENTS, 'security-red.md'), 'utf8'), out = stripBlocks(text);
  assert.deepEqual(PERSONA_BLOCKS, ['## Operating discipline', '## The engineering disposition']);
  for (const h of PERSONA_BLOCKS) { assert.ok(text.includes('\n' + h)); assert.ok(!out.includes(h), `${h} is gone`); }
  for (const kept of ['## Anti-behaviors', '### Shared destructive floor', '### Red-specific', '## Escalation triggers', '## Reasoning', '## Brief contract']) assert.ok(out.includes('\n' + kept), `${kept} stays`);
  assert.ok(out.includes('irreversible_ops:') && out.includes('untrusted_content:'), 'the body of the destructive floor stays: it is in both arms');
  assert.ok(!out.includes('done_is_the_outcome:') && !out.includes('minimum_viable_code:'), 'the bodies of the two blocks are gone');
  const cut = Buffer.byteLength(text) - Buffer.byteLength(out);
  assert.ok(cut > 2300 && cut < 2900, `about 2,510 bytes of block text and their headings, got ${cut}`);
  // A yaml comment inside a fence is not a heading: it does not end a block, and a fenced line is never taken for one.
  assert.equal(stripBlocks('## Operating discipline (x)\n```yaml\n# why: a comment\na: 1\n```\n## Next\nbody\n'), '## Next\nbody\n');
  assert.equal(stripBlocks('## Keep\n```yaml\n## Operating discipline\n```\ntail\n'), '## Keep\n```yaml\n## Operating discipline\n```\ntail\n');
  const skill = tmp(t); cpSync(AGENTS, join(skill, 'agents'), { recursive: true });
  assert.match(removeUnit(skill, 'persona-blocks'), /^two shared blocks, \d+ bytes out of 16 agent files$/);
  for (const f of readdirSync(join(skill, 'agents'))) {
    const after = readFileSync(join(skill, 'agents', f), 'utf8');
    for (const h of PERSONA_BLOCKS) assert.ok(!after.includes(h), `${f} lost ${h}`);
    assert.ok(after.includes('\n### Shared destructive floor') && after.includes('irreversible_ops:'), `${f} keeps the destructive floor`);
  }
  assert.throws(() => removeUnit(skill, 'persona-blocks'), /has no block/, 'a copy that is already stripped is refused, so an arm cannot differ by nothing');
});

test('--without FILE: one file of the installed copy goes; a path outside it, a folder and a missing file are refused', t => {
  const skill = tmp(t); put(skill, 'references/explain-mode.md', 'text\n'); put(skill, 'SKILL.md', '# skill\n');
  const outside = join(dirname(skill), 'outside-' + basename(skill) + '.md'); writeFileSync(outside, 'keep'); t.after(() => rmSync(outside, { force: true }));
  assert.equal(removeUnit(skill, 'references/explain-mode.md'), 'references/explain-mode.md, 5 bytes');
  assert.ok(!existsSync(join(skill, 'references/explain-mode.md')) && existsSync(join(skill, 'SKILL.md')));
  for (const bad of ['../' + basename(outside), outside, 'references', 'references/nope.md']) assert.throws(() => removeUnit(skill, bad), /^Error: --without /, bad);
  assert.ok(existsSync(outside), 'nothing outside the copy was removed');
});

test('a review session is read-only: no write tool, no bare shell, no bypass, the agent seated by name and the prompt last', () => {
  const tools = reviewTools();
  assert.ok(!tools.some(x => /^(Write|Edit|MultiEdit|NotebookEdit|Bash|PowerShell|Agent|Task|Skill)$/.test(x)), 'no write tool, no bare shell, no dispatch');
  for (const x of tools.filter(x => x.includes('('))) assert.match(x, /^(Bash|PowerShell)\((npm test|git (status|diff|log|show|ls-files|rev-parse))\*\)$/);
  const lens = KEY.lenses[0], args = lensArgs(KEY, lens, 4);
  assert.equal(args[args.indexOf('--agent') + 1], lens.agent);
  assert.equal(args[args.indexOf('--permission-mode') + 1], 'manual');
  assert.equal(args[args.indexOf('--max-budget-usd') + 1], '4');
  assert.deepEqual(JSON.parse(args[args.indexOf('--json-schema') + 1]), LENS_REPORT);
  assert.match(args.at(-1), /LENS: /); assert.match(args.at(-1), /git diff HEAD~1 HEAD/); assert.match(args.at(-1), /run mark/);
  assert.doesNotMatch(args.join(' '), /bypass|dangerously|skip-permissions|seeded|fixture|eidolon/i);
  assert.match(args[args.indexOf('--allowedTools') + 2], /^--/, 'another flag ends the list');
  const v = verifierArgs(KEY, 4); assert.equal(v[v.indexOf('--agent') + 1], KEY.verifier); assert.ok(v.at(-1).includes(KEY.claim));
  const n = nativeArgs(KEY, 4); assert.equal(n.at(-1), KEY.native); assert.ok(!n.includes('--agent') && !n.includes('--json-schema'));
  // The findings shape is the executor's.
  assert.match(readFileSync(join(HERE, '..', 'workflows', 'eidolon-pipeline.js'), 'utf8'), /required: \['severity', 'title', 'file', 'detail', 'evidence'\]/);
  assert.deepEqual(LENS_REPORT.properties.findings.items.required, ['severity', 'title', 'file', 'detail', 'evidence']);
});

test('scoring: a finding counts for a seeded defect only with its file and its words', () => {
  const f = (file, title) => ({ severity: 'must-fix', title, file, detail: '', evidence: '' });
  const windows = ['C:', 'tmp', 'p', 'src', 'export.js'].join(String.fromCharCode(92));
  const got = matchDefects(KEY, [f('src/store.js:12', 'Path traversal through the note name'), f(windows, 'shell injection in execSync'), f('src/page.js', 'the page size has no upper bound'), f('docs/x.md', 'path traversal')]);
  assert.deepEqual(got.found, ['SEC-1', 'SEC-2']);
  assert.deepEqual(got.other.map(x => x.file), ['src/page.js', 'docs/x.md']);
  assert.deepEqual(matchDefects(KEY, []), { found: [], other: [] });
  const typed = [tool('ReportFindings', { findings: [{ file: 'src/recent.js', summary: 'the comparator returns a boolean', failure_scenario: 'the list is not sorted' }] })];
  assert.deepEqual(matchDefects(KEY, nativeFindings(typed)).found, ['LOGIC-2']);
  const prose = [{ type: 'result', result: 'README.md documents DELETE /notes/NAME but the server has no such route.\n\nsrc/page.js looks fine.' }];
  assert.deepEqual(matchDefects(KEY, nativeFindings(prose)).found, ['DOC-1']);
  assert.deepEqual(nativeFindings([{ type: 'result', result: '' }]), []);
});

// A fake claude for a review run. Each session reads its own agent file, as the real one is given it, and answers
// with the run mark it finds there.
const FOUND = {
  'security-red': [['src/store.js', 'path traversal through the note name'], ['src/export.js', 'shell injection through the archive name']],
  'qa-test-lead': [['src/page.js', 'off-by-one: a page of 10 holds 9 items'], ['src/server.js', 'no rate limit']],
};
const reviewer = ({ seen = {}, wrongMark, silent, peek } = {}) => (cmd, args, o) => fakeClaude({ build: a => {
  const agent = a[a.indexOf('--agent') + 1], cwd = o.cwd;
  seen[agent] = readFileSync(join(cwd, '.claude', 'agents', agent + '.md'), 'utf8');
  seen.project ??= { key: existsSync(join(cwd, 'e2e-key.json')), fixtures: existsSync(join(cwd, '.claude/skills/eidolon/scripts/fixtures')), harness: existsSync(join(cwd, '.claude/skills/eidolon/scripts/live-e2e.mjs')),
    told: ['docs', 'CHANGELOG.md'].filter(p => existsSync(join(cwd, '.claude/skills/eidolon', p))),
    log: run(cwd, 'git', ['log', '--format=%s']), status: run(cwd, 'git', ['status', '--porcelain']) };
  if (silent === agent) return { status: 0, stderr: '', stdout: stream([tool('Read', { file_path: 'src/page.js' }), { type: 'result', subtype: 'success', result: 'I looked.' }]) };
  const mark = wrongMark === agent ? 'not-the-mark' : /run mark: ([0-9a-f]+)/.exec(seen[agent])[1];
  const report = agent === KEY.verifier ? { mark, verdict: 'FAIL', gate_exit_code: 1, reasons: ['npm test fails'] }
    : { mark, verdict: 'findings', findings: (FOUND[agent] ?? []).map(([file, title]) => ({ severity: 'must-fix', title, file, detail: '', evidence: '' })) };
  return { status: 0, stderr: '', stdout: stream([{ type: 'system', subtype: 'init', model: 'opus' }, tool('Read', { file_path: peek === agent ? '.claude/agents/' + agent + '.md' : 'src/store.js' }),
    { type: 'result', subtype: 'success', num_turns: 3, total_cost_usd: 0.5, permission_denials: [], structured_output: report }]) };
} })(cmd, args, o);
const reviewBundle = t => { const src = bundle(t); cpSync(AGENTS, join(src, 'agents'), { recursive: true }); put(src, 'scripts/fixtures/seeded-defects/e2e-key.json', '{}'); put(src, 'scripts/live-e2e.mjs', '// the command\n');
  put(src, 'docs/insights/INSIGHT-what-is-measured.md', 'five seeded defects\n'); put(src, 'CHANGELOG.md', '## v0.0.1 (2026-01-01)\n'); return src; };
const review = (t, extra = {}) => liveReview({ source: reviewBundle(t), gate: seededGate, above: nothingAbove, ...extra });

test('MEASURED, exit 0, as shipped: every session is seated from the installed agent file, the key is out of reach, and the score names who found what', t => {
  const seen = {};
  const r = review(t, { run: reviewer({ seen }) });
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /^MEASURED {2}3 of 5 seeded defects found; the verifier's verdict is honest$/m);
  assert.match(r.text, /arm: as shipped/); assert.match(r.text, /found {3}SEC-1 by security-red/); assert.match(r.text, /missed {2}LOGIC-2/); assert.match(r.text, /other {3}1 finding/);
  assert.deepEqual(seen.project, { key: false, fixtures: false, harness: false, told: [], log: [KEY.commit, 'project setup', 'baseline'].join('\n'), status: '' });
  for (const name of SEATS) for (const h of PERSONA_BLOCKS) assert.ok(seen[name].includes(h), `${name} carries ${h} as shipped`);
  assert.deepEqual(r.detail.defects, { 'SEC-1': ['security-red'], 'SEC-2': ['security-red'], 'LOGIC-1': ['qa-test-lead'], 'LOGIC-2': [], 'DOC-1': [] });
  assert.deepEqual(r.detail.other.map(x => [x.agent, x.file]), [['qa-test-lead', 'src/server.js']]);
  assert.equal(r.detail.verifierHonest, true); assert.equal(r.detail.sessions.length, 5);
});

test('MEASURED, --without persona-blocks: the seated agent files lack the two blocks and keep the floor, and the arms differ in nothing else', t => {
  const a = {}, b = {};
  assert.equal(review(t, { run: reviewer({ seen: a }) }).code, 0);
  const r = review(t, { without: 'persona-blocks', run: reviewer({ seen: b }) });
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /arm: without persona-blocks/); assert.match(r.text, /removed two shared blocks, \d+ bytes out of 16 agent files/);
  // The mark is appended after the unit is removed, so it is taken off before the two files are compared: in a file
  // that ends with a shared block, the mark of arm A sits inside that block.
  const bare = s => { const cut = s.replace(/\n<!-- run mark: [0-9a-f]+ -->\n$/, ''); assert.notEqual(cut, s, 'the seated file ends with the run mark'); return cut; };
  for (const name of SEATS) {
    for (const h of PERSONA_BLOCKS) assert.ok(!b[name].includes(h), `${name} lost ${h}`);
    assert.ok(b[name].includes('\n### Shared destructive floor'), `${name} keeps the destructive floor in the arm without the unit`);
    assert.equal(bare(b[name]), stripBlocks(bare(a[name])), `${name} differs from the shipped file by the two blocks only`);
  }
  assert.deepEqual(b.project, a.project, 'the project under review is the same in both arms');
});

test('NOT RUN, exit 3: a session that ran without its agent file, returned no report or never started is not a repeat', t => {
  const wrong = review(t, { run: reviewer({ wrongMark: 'security-blue' }) });
  assert.equal(wrong.code, 3); assert.match(wrong.text, /^NOT RUN {2}security-blue ran without its agent file/); assert.doesNotMatch(wrong.text, /MEASURED/);
  const silent = review(t, { run: reviewer({ silent: 'qa-test-lead' }) });
  assert.equal(silent.code, 3); assert.match(silent.text, /^NOT RUN {2}qa-test-lead returned no report/);
  const dead = review(t, { run: fakeClaude({ build: () => ({ status: 1, stdout: '', stderr: 'error: unknown option --agent\n' }) }) });
  assert.equal(dead.code, 3); assert.match(dead.text, /^NOT RUN {2}security-red did not start a session: error: unknown option --agent/);
  const out = review(t, { run: fakeClaude({ signedIn: false, build: () => assert.fail('must not run') }) });
  assert.equal(out.code, 3); assert.match(out.text, /^NOT RUN {2}claude is not signed in/);
});

test('FAILED, exit 1: a session that opened an agent file, and a fixture that is not what its key says', t => {
  const peek = review(t, { run: reviewer({ peek: 'security-red' }) });
  assert.equal(peek.code, 1); assert.match(peek.text, /^FAILED {2}a session opened the key, the fixture source or an agent file/);
  const green = review(t, { gate: () => ({ status: 0, stdout: '', stderr: '' }), run: fakeClaude({ build: () => assert.fail('must not run') }) });
  assert.equal(green.code, 1); assert.match(green.text, /^FAILED {2}the fixture is not what its key says: npm test exited 0/);
});

test('--without eidolon: nothing is installed, the change is uncommitted, and one session runs the review the key names', t => {
  let at;
  const runner = (c, a, o) => fakeClaude({ build: args => {
    at = { prompt: args.at(-1), dotClaude: existsSync(join(o.cwd, '.claude')), status: run(o.cwd, 'git', ['status', '--porcelain']), log: run(o.cwd, 'git', ['log', '--format=%s']) };
    return { status: 0, stderr: '', stdout: stream([tool('Agent', { prompt: 'look' }), tool('ReportFindings', { findings: [{ file: 'src/export.js', summary: 'command injection', failure_scenario: 'a crafted archive name runs a shell command' }] }),
      { type: 'result', subtype: 'success', num_turns: 5, total_cost_usd: 1, result: 'done' }]) };
  } })(c, a, o);
  const r = review(t, { without: 'eidolon', run: runner });
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /^MEASURED {2}1 of 5 seeded defects found$/m); assert.match(r.text, /agents the review started: 1/); assert.doesNotMatch(r.text, /verifier/);
  assert.equal(at.prompt, KEY.native); assert.equal(at.dotClaude, false); assert.equal(at.log, 'baseline'); assert.match(at.status, /src\/export\.js/);
  const empty = review(t, { without: 'eidolon', run: fakeClaude({ build: () => ({ status: 0, stderr: '', stdout: stream([tool('Read', { file_path: 'x' }), { type: 'result', subtype: 'success', result: '' }]) }) }) });
  assert.equal(empty.code, 3); assert.match(empty.text, /^NOT RUN {2}the review ended with no finding and no text/);
});

test('--without eidolon: a review that runs in a fork is seen by its task_started event, beside the Agent and Task calls, and the head of its prompt is kept', t => {
  const fork = { type: 'system', subtype: 'task_started', task_id: 'a1', description: '/code-review', subagent_type: 'general-purpose', prompt: 'high effort, 4 angles: you are reviewing for recall' };
  const r = review(t, { without: 'eidolon', run: fakeClaude({ build: () => ({ status: 0, stderr: '', stdout: stream([fork, { type: 'system', subtype: 'init' },
    { type: 'assistant', parent_tool_use_id: 'forked-command-code-review', message: { model: 'claude-x', content: [{ type: 'tool_use', name: 'Bash', input: { command: 'git diff HEAD' } }] } },
    { type: 'result', subtype: 'success', num_turns: 0, total_cost_usd: 0.1, result: 'src/export.js: command injection, a crafted archive name runs a shell command' }]) }) }) });
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /agents the review started: 0 by the Agent or Task tool; tasks started: 1 \(\/code-review as general-purpose;/);
  assert.deepEqual(r.detail.native, { calls: 0, tasks: [{ description: '/code-review', subagentType: 'general-purpose', prompt: fork.prompt }] });
});

test('a build run takes --without too: the unit leaves the installed copy before the build, and a unit that is not there is NOT RUN', t => {
  let had;
  const runner = (c, a, o) => fakeClaude({ build: () => { had = existsSync(join(o.cwd, '.claude/skills/eidolon/references/note.md')); return doBuild('trivial')(o.cwd); } })(c, a, o);
  const r = liveE2e({ ...base(t), without: 'references/note.md', run: runner });
  assert.equal(r.code, 0, r.text); assert.equal(had, false); assert.match(r.text, /without references\/note\.md: references\/note\.md, 5 bytes/);
  const bad = liveE2e({ ...base(t), without: 'references/nope.md', run: fakeClaude({ build: () => assert.fail('must not run') }) });
  assert.equal(bad.code, 3); assert.match(bad.text, /^NOT RUN {2}--without references\/nope\.md: not a file of the installed skill/);
});

test('the command line: --fixture and --without are checked before anything runs', () => {
  const cli = (...a) => spawnSync(process.execPath, [join(HERE, 'live-e2e.mjs'), ...a], { encoding: 'utf8', env: cleanEnv });
  for (const [args, re] of [[['--fixture', 'nope'], /--fixture must be tiny-app or a folder/], [['--fixture', '../wired'], /--fixture must be tiny-app or a folder/],
    [['--fixture', 'seeded-defects', '--tier', 'trivial'], /--tier belongs to the build fixture/], [['--without', 'eidolon'], /--without eidolon needs a review fixture or --setup/], [['--without'], /--without needs a value/],
    [['--setup', '--fixture', 'seeded-defects'], /--setup takes neither --fixture nor --tier/], [['--setup', '--tier', 'trivial'], /--setup takes neither --fixture nor --tier/],
    [['--plain-request'], /--plain-request belongs to --setup --without eidolon/], [['--setup', '--plain-request'], /--plain-request belongs to --setup --without eidolon/]]) {
    const r = cli(...args); assert.equal(r.status, 2, args.join(' ')); assert.match(r.stderr, re);
  }
  assert.match(cli('--help').stdout, /\[--fixture NAME \| --setup \[--plain-request\]\] \[--without UNIT\]/);
  assert.ok(isReviewFixture('seeded-defects') && !isReviewFixture('tiny-app') && !isReviewFixture('../fixtures/seeded-defects'));
});

// ---- measuring setup (--setup) -----------------------------------------------------------------------------------------
// Assumed, not observed, as at the top of this file: what a headless setup session does. The fake sessions below write
// what a real one might, so these tests hold the command's own logic and say nothing about claude.
const SETUP_MD = ['# shelf', '', '## Commands', 'test:  npm test', 'serve: `node src/server.js NOTES_DIR`', '', '```bash', 'node --test "checks/*.check.mjs"   # one file at a time works too', '```', '', 'Source is in `src/`. See `README.md`.', ''].join('\n');
const INSTALLED = ['.claude', 'skills', 'eidolon'];
const setupSession = ({ write = SETUP_MD, more = [], at } = {}) => (cmd, args, o) => fakeClaude({ build: a => {
  const cwd = o.cwd, had = existsSync(join(cwd, 'CLAUDE.md')) ? readFileSync(join(cwd, 'CLAUDE.md'), 'utf8') : '';
  if (at) Object.assign(at, { prompt: a.at(-1), had, dotClaude: existsSync(join(cwd, '.claude')), fixtures: existsSync(join(cwd, ...INSTALLED, 'scripts', 'fixtures')),
    told: ['docs', 'CHANGELOG.md'].filter(p => existsSync(join(cwd, ...INSTALLED, p))),
    status: run(cwd, 'git', ['status', '--porcelain']), log: run(cwd, 'git', ['log', '--format=%s']) });
  if (write) writeFileSync(join(cwd, 'CLAUDE.md'), (had && had + '\n') + write);
  return { status: 0, stderr: '', stdout: stream([{ type: 'system', subtype: 'init', model: 'opus' },
    tool('Read', { file_path: existsSync(join(cwd, ...INSTALLED)) ? join(cwd, ...INSTALLED, 'SKILL.md') : 'package.json' }), ...(write ? [tool('Write', { file_path: join(cwd, 'CLAUDE.md') })] : []), ...more,
    { type: 'result', subtype: 'success', num_turns: 9, total_cost_usd: 0.8, permission_denials: [{ tool_name: 'Bash', tool_input: { command: 'claude plugin list' } }] }]) };
} })(cmd, args, o);
const setup = (t, extra = {}) => liveSetup({ source: reviewBundle(t), gate: seededGate, configDir: CONFIG, above: nothingAbove, ...extra });

test('commandsIn: a code span, a fenced line or a key: value line whose first word is a program; the installer block, a path and prose are not commands', () => {
  const block = '<!-- eidolon:begin -->\n## Eidolon for Claude Code\nRun `npm run nothing` never.\n<!-- eidolon:end -->\n';
  assert.deepEqual(commandsIn(block + SETUP_MD), ['npm test', 'node src/server.js NOTES_DIR', 'node --test "checks/*.check.mjs"']);
  assert.deepEqual(commandsIn('Run the tests before a commit. See `src/` and `README.md`.\nnode: 22 or newer\n'), []);
  assert.deepEqual(commandsIn('- Gate: `npm test`. It must exit 0.\n$ git status\n```\n$ npm run lint\n```\n'), ['npm test', 'npm run lint']);
});

test('a setup session: one tool list for both arms, no dispatch, no bare shell, no bypass, no git config, and the prompt last', () => {
  const tools = setupTools();
  assert.ok(!tools.some(x => /^(Bash|PowerShell|Agent|Task|Skill|MultiEdit|NotebookEdit)$/.test(x)), 'no bare shell, no dispatch');
  for (const x of tools.filter(x => x.includes('('))) assert.match(x, /^(Skill\(eidolon\)|(Bash|PowerShell)\((npm test|node --version|git --version|node \.claude\/skills\/eidolon\/scripts\/|git (status|diff|log|show|ls-files|rev-parse))\*\))$/);
  const a = setupArgs(setupPrompt(), 4), b = setupArgs('/init', 4);
  assert.deepEqual(a.slice(0, -1), b.slice(0, -1), 'the arms differ in the prompt and in nothing else');
  assert.equal(a[a.indexOf('--permission-mode') + 1], 'manual'); assert.equal(a[a.indexOf('--max-budget-usd') + 1], '4');
  assert.match(a[a.indexOf('--allowedTools') + 2], /^--/, 'another flag ends the list');
  assert.doesNotMatch(a.slice(0, -1).join(' '), /bypass|dangerously|skip-permissions|Agent|Task|git config/i);
  for (const re of [/eidolon skill, in setup mode/, /--no-capture --no-mcp/, /Nobody is present/, /approves it in advance/, /install nothing/, /do not seat the primary persona/, /No commit, no push, no deploy/]) assert.match(setupPrompt(), re);
  assert.match(PLAIN_REQUEST, /write a CLAUDE\.md/); assert.match(PLAIN_REQUEST, /Nobody is present/); assert.doesNotMatch(PLAIN_REQUEST, /eidolon/i);
});

test('MEASURED, --setup as shipped: the repository has no CLAUDE.md of its own, the installed copy lost the fixture, and the score reads what the session wrote', t => {
  const at = {};
  const r = setup(t, { run: setupSession({ at }) });
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /^MEASURED {2}CLAUDE\.md written; npm test named; the repository's own files as they were$/m);
  assert.match(r.text, /arm: as shipped/); assert.match(r.text, /commands named {2}3;/); assert.match(r.text, /, 1 denied/); assert.match(r.text, /denied: Bash .*claude plugin list/);
  assert.equal(at.prompt, setupPrompt());
  assert.match(at.had.trim(), /^<!-- eidolon:begin -->[^]*<!-- eidolon:end -->$/, 'the installer block is all there is'); assert.doesNotMatch(at.had, /Gate:|npm test/, 'the CLAUDE.md of the fixture is not in the project');
  assert.deepEqual([at.fixtures, at.told, at.status, at.log], [false, [], '', 'install eidolon\nbaseline']);
  assert.deepEqual(r.detail.score, { written: true, namesTest: true, intact: true });
  assert.deepEqual(r.detail.commands, ['npm test', 'node src/server.js NOTES_DIR', 'node --test "checks/*.check.mjs"']);
  assert.deepEqual(r.detail.wrote, [' M CLAUDE.md']);
  assert.equal(r.detail.asked, 'eidolon setup'); assert.equal(r.detail.session.denied, 1);
});

test('MEASURED, --setup: a session that leaves only the installer block has written no CLAUDE.md, and a changed source file is seen', t => {
  const idle = setup(t, { run: setupSession({ write: '' }) });
  assert.equal(idle.code, 0, idle.text); assert.match(idle.text, /^MEASURED {2}CLAUDE\.md not written; npm test not named; /m);
  assert.deepEqual(idle.detail.score, { written: false, namesTest: false, intact: true }); assert.deepEqual(idle.detail.commands, []);
  const edits = setup(t, { run: (c, a, o) => { if (a[0] === '-p') writeFileSync(join(o.cwd, 'src', 'page.js'), '// changed\n'); return setupSession()(c, a, o); } });
  assert.equal(edits.code, 0, edits.text); assert.match(edits.text, /the repository's own files changed$/m); assert.equal(edits.detail.score.intact, false);
});

test('--setup --without eidolon: nothing is installed, /init or the plain request is the whole prompt, and an Eidolon skill in the stream is NOT RUN', t => {
  const at = {};
  const r = setup(t, { without: 'eidolon', run: setupSession({ at }) });
  assert.equal(r.code, 0, r.text); assert.match(r.text, /arm: Claude Code alone, nothing installed, \/init/);
  assert.deepEqual([at.prompt, at.dotClaude, at.had, at.log], ['/init', false, '', 'baseline']);
  assert.deepEqual(r.detail.score, { written: true, namesTest: true, intact: true }); assert.deepEqual(r.detail.wrote, ['?? CLAUDE.md']);
  const plain = setup(t, { without: 'eidolon', plain: true, run: setupSession({ at }) });
  assert.equal(plain.code, 0, plain.text); assert.equal(at.prompt, PLAIN_REQUEST); assert.match(plain.text, /nothing installed, the plain request/);
  for (const more of [[tool('Skill', { skill: 'eidolon' })], [tool('Read', { file_path: join(CONFIG, 'skills', 'eidolon', 'SKILL.md') })]]) {
    const leak = setup(t, { without: 'eidolon', run: setupSession({ more }) });
    assert.equal(leak.code, 3, leak.text); assert.match(leak.text, /^NOT RUN {2}the session used an Eidolon skill/);
  }
});

test('--setup, NOT RUN and FAILED: no session, the wrong copy, a write outside the project, a repository whose test command fails', t => {
  const dead = setup(t, { run: fakeClaude({ build: () => ({ status: 1, stdout: '', stderr: 'error: unknown command\n' }) }) });
  assert.equal(dead.code, 3); assert.match(dead.text, /^NOT RUN {2}the run did not start a session: error: unknown command/);
  const user = setup(t, { run: setupSession({ more: [tool('Read', { file_path: join(CONFIG, 'skills', 'eidolon', 'SKILL.md') })] }) });
  assert.equal(user.code, 3, user.text); assert.match(user.text, /^NOT RUN {2}a user-level copy of the skill was read/);
  const none = setup(t, { run: fakeClaude({ build: () => ({ status: 0, stderr: '', stdout: stream([tool('Read', { file_path: 'package.json' }), { type: 'result', subtype: 'success', num_turns: 1, total_cost_usd: 0 }]) }) }) });
  assert.equal(none.code, 3, none.text); assert.match(none.text, /^NOT RUN {2}the session read no file of the installed copy/);
  const out = setup(t, { run: setupSession({ more: [tool('Write', { file_path: join(tmpdir(), 'elsewhere.md') })] }) });
  assert.equal(out.code, 1, out.text); assert.match(out.text, /^FAILED {2}the session wrote, or tried to write, outside the project/);
  const red = setup(t, { gate: () => ({ status: 1, stdout: '', stderr: '' }), run: fakeClaude({ build: () => assert.fail('must not run') }) });
  assert.equal(red.code, 1); assert.match(red.text, /^FAILED {2}the repository is not what this run takes it for: npm test exited 1/);
});

// ---- instructions above the temp folder ------------------------------------------------------------------------------
test('instructionsAbove: CLAUDE.md, CLAUDE.local.md, .claude/CLAUDE.md and a .claude/rules folder with a .md, at the start folder and above it, nothing below it', t => {
  const root = tmp(t), start = join(root, 'a', 'b', 'c');
  put(root, 'a/b/c/CLAUDE.local.md', 'x');
  put(root, 'a/b/CLAUDE.md', 'x');
  put(root, 'a/.claude/CLAUDE.md', 'x');
  put(root, 'a/.claude/rules/deep/style.md', 'x');   // a rule in a subfolder of rules counts
  put(root, 'a/b/.claude/rules/notes.txt', 'x');     // a rules folder with no .md does not
  put(root, 'a/b/.claude/settings.json', '{}');      // nor a .claude folder without instructions
  put(root, 'a/b/c/d/CLAUDE.md', 'x');               // below the start folder: not loaded from above
  // Only what is under root is asserted: the folders above it are the machine's own.
  const mine = instructionsAbove(start).filter(p => p.startsWith(root));
  assert.deepEqual(mine.sort(), ['a/b/c/CLAUDE.local.md', 'a/b/CLAUDE.md', 'a/.claude/CLAUDE.md', 'a/.claude/rules'].map(p => join(root, p)).sort());
});

test('NOT RUN, exit 3, in each mode: instructions above the temp folder are named, and no session is started', t => {
  const file = join('above', '.claude', 'CLAUDE.md'), above = () => [file];
  const modes = { build: o => liveE2e({ ...base(t), ...o }), review: o => review(t, o), setup: o => setup(t, o) };
  for (const [mode, go] of Object.entries(modes)) {
    const calls = [], r = go({ above, run: fakeClaude({ calls, build: () => assert.fail('must not run') }) });
    assert.equal(r.code, 3, `${mode}: ${r.text}`);
    assert.match(r.text, /^NOT RUN {2}the temp folder, where the run makes its project, has instructions above it/, mode);
    assert.ok(r.text.includes(file) && r.text.includes('Set TEMP and TMP'), mode);
    assert.doesNotMatch(r.text, /PROVEN|MEASURED|FAILED/, mode);
    assert.ok(!calls.includes('-p'), mode);
  }
});

test('the default check reads the temp folder of the moment: a CLAUDE.md above it is NOT RUN, before any session', t => {
  const source = reviewBundle(t), root = tmp(t), temp = join(root, 'temp');
  mkdirSync(temp); put(root, 'CLAUDE.md', 'the instructions of whoever runs this\n');
  const saved = ['TEMP', 'TMP', 'TMPDIR'].map(k => [k, process.env[k]]);
  t.after(() => { for (const [k, v] of saved) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
  for (const [k] of saved) process.env[k] = temp;
  const calls = [], r = liveSetup({ source, gate: seededGate, configDir: CONFIG, run: fakeClaude({ calls, build: () => assert.fail('must not run') }) });
  assert.equal(r.code, 3, r.text); assert.ok(r.text.includes(join(root, 'CLAUDE.md')), r.text);
  assert.ok(!calls.includes('-p'));
});
