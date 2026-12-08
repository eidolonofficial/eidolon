import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, parse, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { install as installOnce, planInstall, applyPlan, fingerprint } from './install.mjs';
// install() applies only a previewed plan (F27): bind the digest the way the Hearth wrapper does.
const install = o => installOnce(o?.dryRun === false && !o.expectedPlan ? { ...o, expectedPlan: planInstall(o).digest } : o);
const source = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const script = join(source, 'scripts/install.mjs');
function tmp(t) { const p = realpathSync.native(mkdtempSync(join(tmpdir(), 'eidolon-install-'))); t.after(() => rmSync(p, { recursive: true, force: true })); return p; }
function put(root, path, content) { const p = join(root, path); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, content); }
const settings = root => JSON.parse(readFileSync(join(root, '.claude/settings.json')));
test('dry-run makes no filesystem changes', t => {
  const root = tmp(t); assert.equal(install({ project: root }).dryRun, true); assert.deepEqual(readdirSync(root), []);
});
test('a default project install writes the skill, the instructions, the ignore block and the stub, and no wiring', t => {
  const root = tmp(t); const result = install({ project: root, dryRun: false }); assert.ok(result.changed > 0);
  assert.ok(existsSync(join(root, '.claude/skills/eidolon/SKILL.md')));
  assert.ok(!existsSync(join(root, '.agents')) && !existsSync(join(root, 'AGENTS.md')));
  const claude = readFileSync(join(root, 'CLAUDE.md'), 'utf8'); assert.match(claude, /## Eidolon for Claude Code/);
  assert.match(readFileSync(join(root, '.gitignore'), 'utf8'), /^# eidolon:begin$/m);
  assert.equal(readFileSync(join(root, '.claude/eidolon-manifest.yaml'), 'utf8'), 'version: 1\n', 'the stub names no policy manifest');
  assert.ok(!existsSync(join(root, '.claude/settings.json')), 'no settings file: no handlers, no onFailure, no deny floor, no env or effort keys');
  assert.ok(!existsSync(join(root, '.eidolon/policy-manifest.json')), 'no policy manifest');
  assert.deepEqual(readdirSync(root).sort(), ['.claude', '.eidolon', '.gitignore', 'CLAUDE.md']);
  assert.deepEqual(readdirSync(join(root, '.claude')).sort(), ['eidolon-manifest.yaml', 'skills']);
  assert.deepEqual(readdirSync(join(root, '.eidolon')), ['backups']);
});
test('user skill install does not wire global hooks', t => {
  const root = tmp(t); install({ home: root, dryRun: false });
  assert.ok(existsSync(join(root, '.claude/skills/eidolon/SKILL.md'))); assert.ok(!existsSync(join(root, '.claude/settings.json')));
});
test('existing skills require explicit replace and retain backups', t => {
  const root = tmp(t); put(root, '.claude/skills/eidolon/SKILL.md', 'local work');
  assert.throws(() => install({ project: root, dryRun: false }), /replace/);
  assert.equal(readFileSync(join(root, '.claude/skills/eidolon/SKILL.md'), 'utf8'), 'local work');
  const result = install({ project: root, dryRun: false, replace: true });
  const receipt = JSON.parse(readFileSync(join(result.backups, 'receipt.json')));
  const backup = receipt.changes.find(x => x.path.endsWith('eidolon')).backup;
  assert.equal(readFileSync(join(backup, 'SKILL.md'), 'utf8'), 'local work');
});
test('binary assets are copied byte-for-byte', t => {
  const root = tmp(t), src = tmp(t); const bytes = Buffer.from([0,255,254,128,1]);
  put(src, 'SKILL.md', '---\nname: sample\ndescription: test\n---\n'); put(src, 'assets/image.bin', bytes);
  install({ home: root, sources: [{ name: 'sample', source: src }], dryRun: false });
  assert.deepEqual(readFileSync(join(root, '.claude/skills/sample/assets/image.bin')), bytes);
});
test('destination race is caught before existing content is overwritten', t => {
  const root = tmp(t); put(root, 'CLAUDE.md', 'old rules'); const plan = planInstall({ project: root });
  assert.throws(() => applyPlan(plan, { dryRun: false, beforeCommit: () => put(root, 'CLAUDE.md', 'concurrent edit') }), /changed during/);
  assert.equal(readFileSync(join(root, 'CLAUDE.md'), 'utf8'), 'concurrent edit');
  assert.ok(!existsSync(join(root, '.claude/skills/eidolon')));
});
test('CLI rejects unknown arguments, including the removed --host, without creating output', t => {
  const root = tmp(t);
  for (const extra of [['--host', 'other'], ['--bogus', 'x']]) {
    const out = spawnSync(process.execPath, [script, '--project', root, ...extra, '--yes'], { encoding: 'utf8' });
    assert.equal(out.status, 1); assert.deepEqual(readdirSync(root), []);
    assert.equal(out.stderr.trim(), 'EIDOLON INSTALL: Unknown option: ' + extra[0], 'the message names the option');
  }
});
const withHome = (home, fn) => {
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  process.env.HOME = home; process.env.USERPROFILE = home;
  try { return fn(); } finally { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
};
const backupsOf = root => { const dir = join(root, '.eidolon/backups'); return existsSync(dir) ? readdirSync(dir) : []; };
const journalOf = root => { const dir = join(root, '.eidolon/backups'); return JSON.parse(readFileSync(join(dir, readdirSync(dir)[0], 'journal.json'), 'utf8')); };

test('I2 a project that resolves to the home directory is refused before any write', t => {
  const home = tmp(t), env = { ...process.env, HOME: home, USERPROFILE: home };
  const out = spawnSync(process.execPath, [script, '--project', home, '--yes'], { encoding: 'utf8', env });
  assert.equal(out.status, 1); assert.match(out.stderr, /home directory/); assert.deepEqual(readdirSync(home), []);
  withHome(home, () => assert.throws(() => planInstall({ project: home }), /home directory/));
  withHome(home, () => assert.doesNotThrow(() => install({ home, dryRun: false })));
  assert.ok(existsSync(join(home, '.claude/skills/eidolon/SKILL.md')));
});
test('I6 a failure between two renames restores prior targets, removes new ones, and journals the phase', t => {
  const root = tmp(t); put(root, 'CLAUDE.md', 'rules\n'); put(root, '.claude/settings.json', '{"custom":1}');
  const plan = planInstall({ project: root }); let seen;
  const afterRename = ({ path, step }) => {
    if (step !== 'install' || !path.endsWith('CLAUDE.md')) return;
    seen = journalOf(root);
    throw Error('injected failure');
  };
  assert.throws(() => applyPlan(plan, { dryRun: false, afterRename }), /injected failure/);
  assert.equal(seen.phase, 'applying'); assert.ok(seen.changes.some(c => c.path.endsWith('CLAUDE.md') && c.phase === 'installed'));
  assert.equal(readFileSync(join(root, 'CLAUDE.md'), 'utf8'), 'rules\n');
  assert.equal(readFileSync(join(root, '.claude/settings.json'), 'utf8'), '{"custom":1}', 'a file the plan never names is left alone');
  for (const gone of ['.claude/skills', '.claude/eidolon-manifest.yaml', '.gitignore', '.eidolon/install.lock']) assert.ok(!existsSync(join(root, gone)), gone);
  assert.equal(journalOf(root).phase, 'rolled-back');
});
test('I6 the lock is retained only when recovery is incomplete', t => {
  const root = tmp(t); put(root, 'CLAUDE.md', 'rules\n');
  const plan = planInstall({ project: root });
  const afterRename = ({ path, step }) => { if (step === 'install' && path.endsWith('CLAUDE.md')) { writeFileSync(path, 'concurrent'); throw Error('injected failure'); } };
  assert.throws(() => applyPlan(plan, { dryRun: false, afterRename }), /manual recovery/);
  assert.ok(existsSync(join(root, '.eidolon/install.lock')));
  assert.equal(readFileSync(join(root, 'CLAUDE.md'), 'utf8'), 'concurrent');
  assert.equal(journalOf(root).phase, 'recovery-required');
});
test('I7 an identical reinstall reports changed 0 and creates no backup', t => {
  const root = tmp(t); install({ project: root, dryRun: false });
  const before = backupsOf(root), result = install({ project: root, dryRun: false, replace: true });
  assert.equal(result.changed, 0); assert.equal(result.backups, null); assert.deepEqual(backupsOf(root), before);
  assert.ok(!existsSync(join(root, '.eidolon/install.lock')));
});
test('I8 a failed apply removes directories it created and keeps pre-existing ones', t => {
  const root = tmp(t); mkdirSync(join(root, '.claude'));
  const plan = planInstall({ project: root });
  assert.throws(() => applyPlan(plan, { dryRun: false, beforeCommit: () => { throw Error('boom'); } }), /boom/);
  assert.deepEqual(readdirSync(root), ['.claude']); assert.deepEqual(readdirSync(join(root, '.claude')), []);
});
test('I9 a SKILL.md in the source is never swapped for a host variant, and no dead protections remain', t => {
  const home = tmp(t), src = tmp(t);
  put(src, 'SKILL.md', 'real skill\n'); put(src, 'references/claude-workflow.md', 'variant\n');
  install({ home, sources: [{ name: 'sample', source: src }], dryRun: false });
  assert.equal(readFileSync(join(home, '.claude/skills/sample/SKILL.md'), 'utf8'), 'real skill\n');
  const code = readFileSync(script, 'utf8');
  assert.doesNotMatch(code, /\.agents|security-grader|security-attestation|claude-workflow/i);
  assert.doesNotMatch(code, /mergeGroups|unwireItems|handlerKeys|WIRED_STUB|denyBefore|unifiedDiff/, 'the wiring and unwiring code left with the guard pack');
});

// ---- F1 to F12: execution-review fixes. Every fixture lives under the OS temp directory with a fake HOME. ----
const J = JSON.stringify, sha = bytes => createHash('sha256').update(bytes).digest('hex');
const skillSrc = (t, name = 'sample') => { const s = tmp(t); put(s, 'SKILL.md', '---\nname: ' + name + '\ndescription: fixture\n---\n'); return s; };
const git = (cwd, ...a) => { const r = spawnSync('git', ['-C', cwd, ...a], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
function gitSource(t) {
  const src = tmp(t); git(src, 'init', '-q'); put(src, 'SKILL.md', '---\nname: sample\ndescription: fixture\n---\n'); put(src, '.gitignore', '.env\n');
  git(src, 'add', '-A'); git(src, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'init');
  put(src, '.env', 'SECRET=1'); put(src, 'id.key', 'k'); put(src, 'graphify-out/x.json', '{}'); return src;
}
const fakeEnv = t => { const h = tmp(t); return { ...process.env, HOME: h, USERPROFILE: h, APPDATA: join(h, 'AppData') }; };
const installUrl = pathToFileURL(join(source, 'scripts/install.mjs')).href;
const child = (t, code) => spawnSync(process.execPath, ['--input-type=module', '-e', 'import {install,planInstall,applyPlan} from ' + J(installUrl) + ';\n' + code], { encoding: 'utf8', env: fakeEnv(t) });
const old = new Date(Date.now() - 20 * 60 * 1000);

test('F1 a git source installs tracked files only, never untracked or ignored ones', t => {
  const src = gitSource(t), home = tmp(t);
  install({ home, sources: [{ name: 'sample', source: src }], dryRun: false });
  assert.deepEqual(readdirSync(join(home, '.claude/skills/sample')).sort(), ['.gitignore', 'SKILL.md']);
});
test('a git source leaves out a tracked file that its .gitattributes marks export-ignore, as git archive does', t => {
  const src = gitSource(t), home = tmp(t);
  put(src, '.gitattributes', 'kept-here/** export-ignore\n'); put(src, 'kept-here/a.md', 'a'); put(src, 'ships.md', 'b');
  git(src, 'add', '.gitattributes', 'kept-here/a.md', 'ships.md');
  install({ home, sources: [{ name: 'sample', source: src }], dryRun: false });
  assert.deepEqual(readdirSync(join(home, '.claude/skills/sample')).sort(), ['.gitattributes', '.gitignore', 'SKILL.md', 'ships.md']);
});
test('F2 a git source whose HEAD differs from the lock pin is refused naming both commits; a plain directory pin lands in the receipt', t => {
  const src = gitSource(t), head = git(src, 'rev-parse', 'HEAD'), base = tmp(t), lock = join(base, 'lock.json');
  const files = {}; for (const rel of ['SKILL.md', '.gitignore']) files['sample/' + rel] = sha(readFileSync(join(src, rel)));
  const sources = [{ name: 'sample', source: src }];
  writeFileSync(lock, J({ sources: { sample: head }, files }));
  assert.doesNotThrow(() => planInstall({ home: base, sources, lock }));
  writeFileSync(lock, J({ sources: { sample: 'deadbee0000' }, files }));
  assert.throws(() => planInstall({ home: base, sources, lock }), e => e.message.includes('deadbee0000') && e.message.includes(head));
  const plain = skillSrc(t), home = tmp(t), plock = join(base, 'plain.json');
  writeFileSync(plock, J({ sources: { sample: 'abc1234' }, files: { 'sample/SKILL.md': sha(readFileSync(join(plain, 'SKILL.md'))) } }));
  const result = install({ home, sources: [{ name: 'sample', source: plain }], lock: plock, dryRun: false });
  assert.deepEqual(JSON.parse(readFileSync(join(result.backups, 'receipt.json'), 'utf8')).sources, [{ name: 'sample', commit: 'abc1234' }]);
});
test('F6 a project that contains the home directory, or a filesystem root, is refused', t => {
  const parent = tmp(t), home = join(parent, 'home'), sources = [{ name: 'eidolon', source: skillSrc(t, 'eidolon') }]; mkdirSync(home);
  withHome(home, () => assert.throws(() => planInstall({ project: parent, sources }), /home directory/));
  withHome(home, () => assert.throws(() => planInstall({ project: parse(parent).root, sources }), /filesystem root/));
});
test('F9 a crash after staging leaves no second skill under .claude/skills, and stale stage directories are swept', t => {
  const home = tmp(t), src = skillSrc(t), run = code => child(t, 'const plan=planInstall({home:' + J(home) + ',sources:[{name:"sample",source:' + J(src) + '}]});' + code);
  const crashed = run('applyPlan(plan,{dryRun:false,beforeCommit:()=>process.exit(7)});');
  assert.equal(crashed.status, 7, crashed.stderr);
  const skills = join(home, '.claude/skills'); assert.deepEqual((existsSync(skills) ? readdirSync(skills) : []).filter(n => n !== 'sample'), []);
  rmSync(join(home, '.eidolon/install.lock'), { recursive: true, force: true });
  put(home, '.eidolon/stage/stale-run/x', 'x'); put(home, '.eidolon/stage/fresh-run/y', 'y'); utimesSync(join(home, '.eidolon/stage/stale-run'), old, old);
  const swept = run('applyPlan(plan,{dryRun:false});');
  assert.equal(swept.status, 0, swept.stderr); assert.match(swept.stderr, /stale/i);
  assert.ok(!existsSync(join(home, '.eidolon/stage/stale-run'))); assert.ok(existsSync(join(home, '.eidolon/stage/fresh-run')));
  assert.ok(existsSync(join(skills, 'sample/SKILL.md')));
});
test('F10 a crash after the backup rename journals backed-up, and a stale lock is removed with a note', t => {
  const home = tmp(t), src = skillSrc(t); put(home, '.claude/skills/sample/SKILL.md', 'local work');
  const code = tail => 'const plan=planInstall({home:' + J(home) + ',sources:[{name:"sample",source:' + J(src) + '}],replace:true});' + tail;
  const crashed = child(t, code('applyPlan(plan,{dryRun:false,replace:true,afterRename:({step})=>{if(step==="backup")process.exit(7)}});'));
  assert.equal(crashed.status, 7, crashed.stderr);
  assert.equal(journalOf(home).changes[0].phase, 'backed-up');
  const blocked = child(t, code('applyPlan(plan,{dryRun:false,replace:true});'));
  assert.notEqual(blocked.status, 0); assert.match(blocked.stderr, /install\.lock/);
  utimesSync(join(home, '.eidolon/install.lock'), old, old);
  const later = child(t, code('applyPlan(plan,{dryRun:false,replace:true});'));
  assert.equal(later.status, 0, later.stderr); assert.match(later.stderr, /stale/i);
  assert.equal(readFileSync(join(home, '.claude/skills/sample/SKILL.md'), 'utf8'), readFileSync(join(src, 'SKILL.md'), 'utf8'));
});
test('F11 replacing an existing skill previews added, changed and removed files', t => {
  const home = tmp(t), src = skillSrc(t); put(src, 'keep.md', 'same'); put(src, 'edit.md', 'new'); put(src, 'fresh.md', 'added');
  put(home, '.claude/skills/sample/SKILL.md', readFileSync(join(src, 'SKILL.md'))); put(home, '.claude/skills/sample/keep.md', 'same'); put(home, '.claude/skills/sample/edit.md', 'old'); put(home, '.claude/skills/sample/gone.md', 'bye');
  const preview = install({ home, sources: [{ name: 'sample', source: src }], replace: true }).previews.find(p => p.path === join(home, '.claude/skills/sample'));
  assert.deepEqual(preview.files, { added: ['fresh.md'], changed: ['edit.md'], removed: ['gone.md'] });
});
function cliFixture(t) {
  const base = tmp(t); mkdirSync(join(base, 'scripts')); mkdirSync(join(base, 'hooks'));
  copyFileSync(script, join(base, 'scripts/install.mjs'));
  for (const f of ['confined-path.mjs', 'trusted-exe.mjs']) copyFileSync(join(source, 'hooks', f), join(base, 'hooks', f));
  put(base, 'SKILL.md', '---\nname: eidolon\ndescription: fixture\n---\n');
  const home = tmp(t), env = fakeEnv(t), run = (...a) => spawnSync(process.execPath, [join(base, 'scripts/install.mjs'), '--home', home, ...a], { encoding: 'utf8', env });
  return { home, run };
}
test('F12 --yes without --expect-plan is refused without a digest; the previewed digest is accepted; --help documents it', t => {
  const { home, run } = cliFixture(t);
  const refused = run('--yes'); assert.equal(refused.status, 1);
  assert.match(refused.stderr, /preview first/); assert.doesNotMatch(refused.stderr, /[0-9a-f]{64}/); assert.ok(!existsSync(join(home, '.claude')));
  const preview = run(); assert.equal(preview.status, 0, preview.stderr);
  const line = preview.stdout.match(/To apply exactly this plan: --yes --expect-plan ([0-9a-f]{64})/); assert.ok(line, preview.stdout);
  const applied = run('--yes', '--expect-plan', line[1]); assert.equal(applied.status, 0, applied.stderr);
  assert.ok(existsSync(join(home, '.claude/skills/eidolon/SKILL.md')));
  assert.match(run('--help').stdout, /--expect-plan/);
});

// ---- The default install wires nothing; since 0.3 it is the only install ----
// These fixtures use a stub bundle, so they read no file that another change can touch.
const eidolon = t => [{ name: 'eidolon', source: skillSrc(t, 'eidolon') }];
const foreignGroup = { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo keep' }] };
const SETTINGS = '.claude/settings.json', POLICY = '.eidolon/policy-manifest.json', STUB_FILE = '.claude/eidolon-manifest.yaml';
// The settings and manifest files that the real 0.1.0, 0.1.3 and 0.2.0 installers wrote, and what the 0.2.0 unwire left
// (scripts/fixtures/wired/; wired-detector.test.mjs says how each was made).
const wiredFixture = name => readFileSync(join(source, 'scripts/fixtures/wired', name), 'utf8');
const wire = (root, tag) => { put(root, SETTINGS, wiredFixture(tag + '-settings.json')); put(root, POLICY, wiredFixture(tag + '-manifest.json')); };
const bytes = (root, path) => readFileSync(join(root, path));
const text = (root, path) => readFileSync(join(root, path), 'utf8');
// A plan is compared by its paths: a failed comparison of whole items would print every bundled file.
const pathsOf = plan => plan.items.map(i => i.path);
// A copy of the installer beside a stub bundle: the CLI under test reads only that copy.
function projectCli(t) {
  const base = skillSrc(t, 'eidolon'), env = fakeEnv(t); mkdirSync(join(base, 'scripts')); mkdirSync(join(base, 'hooks'));
  copyFileSync(script, join(base, 'scripts/install.mjs'));
  for (const f of ['confined-path.mjs', 'trusted-exe.mjs']) copyFileSync(join(source, 'hooks', f), join(base, 'hooks', f));
  return (...a) => spawnSync(process.execPath, [join(base, 'scripts/install.mjs'), ...a], { encoding: 'utf8', env });
}

test('v0.2 a default install leaves an existing settings.json byte-identical and writes no wiring', t => {
  const root = tmp(t), sources = eidolon(t);
  const body = '{ "custom": 1,\r\n\t"env": {"CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH": "5"}, "effortLevel": "low", "maxEffortLevel": "high",\n  "hooks": {"PreToolUse": [' + J(foreignGroup) + ']}, "permissions": {"deny": ["Read(./.env)"]} }';
  put(root, SETTINGS, body);
  const preview = install({ project: root, sources });
  for (const absent of [SETTINGS, POLICY]) assert.ok(!preview.paths.includes(join(root, absent)), absent + ' is not in the plan');
  assert.ok(!('notes' in preview), 'a first install carries no notes');
  install({ project: root, sources, dryRun: false });
  assert.deepEqual(bytes(root, SETTINGS), Buffer.from(body));
  assert.ok(!existsSync(join(root, POLICY)));
  assert.equal(text(root, STUB_FILE), 'version: 1\n', 'the stub names no policy manifest');
  assert.ok(existsSync(join(root, '.claude/skills/eidolon/SKILL.md')));
});
test('a default install is not stopped by settings or a policy manifest it cannot read, when they name no Eidolon hook, and leaves them as they are', t => {
  const sources = eidolon(t);
  for (const [file, body] of [
    [SETTINGS, J({ disableAllHooks: true })], ['.claude/settings.local.json', J({ disableAllHooks: true })],
    [SETTINGS, '{not json'], [SETTINGS, J({ hooks: { PreToolUse: [null] } })],
    [SETTINGS, J({ permissions: { deny: 'Bash(rm)' } })], [POLICY, '[]'], [POLICY, '{not json'],
  ]) {
    const root = tmp(t); put(root, file, body);
    install({ project: root, sources, dryRun: false });
    assert.equal(text(root, file), body, body);
    assert.ok(existsSync(join(root, '.claude/skills/eidolon/SKILL.md')), body);
  }
});
test('0.3 a project wired by 0.1.0, by 0.1.3 or by 0.2.0 with --guards is refused before anything is planned or written, with or without replace', t => {
  for (const tag of ['v0.1.0', 'v0.1.3', 'v0.2.0-guards']) {
    const root = tmp(t), sources = eidolon(t); wire(root, tag);
    const was = fingerprint(root);
    for (const extra of [{}, { replace: true }]) {
      assert.throws(() => planInstall({ project: root, sources, ...extra }), /still wired to Eidolon hook files/, tag);
      assert.throws(() => install({ project: root, sources, ...extra }), /npx -y eidolon-hearth@0\.2\.0 \. --unwire/, tag);
      assert.throws(() => installOnce({ project: root, sources, ...extra, dryRun: false, expectedPlan: '0'.repeat(64) }), /nothing was installed/, tag);
    }
    assert.equal(fingerprint(root), was, tag + ': nothing was written');
  }
  // The real bundle is refused the same way, whether or not it still holds the pack files.
  const root = tmp(t); wire(root, 'v0.1.3');
  assert.throws(() => planInstall({ project: root }), /\.claude\/settings\.json: PreToolUse \[Bash\|PowerShell\] runs guard-bash\.mjs/);
});
test('the stub is written once, and a manifest that setup wrote is never replaced by it', t => {
  const root = tmp(t), sources = eidolon(t), full = '# written by setup\nversion: "0.1.0"\n';
  install({ project: root, sources, dryRun: false });
  assert.equal(text(root, STUB_FILE), 'version: 1\n');
  writeFileSync(join(root, STUB_FILE), full);
  assert.ok(!pathsOf(planInstall({ project: root, sources })).includes(join(root, STUB_FILE)), 'a manifest that setup wrote is not in the plan');
  writeFileSync(join(root, STUB_FILE), 'version: 1\r\n');
  assert.ok(!pathsOf(planInstall({ project: root, sources })).includes(join(root, STUB_FILE)), 'a stub checked out with CRLF is still the stub');
});
test('CLI: the default preview shows no hooks and no settings file, and --dry-run is that same preview', t => {
  const run = projectCli(t), root = tmp(t);
  const plain = run('--project', root); assert.equal(plain.status, 0, plain.stderr);
  assert.match(plain.stdout, /^EIDOLON INSTALL PREVIEW \(nothing written\)$/m);
  assert.doesNotMatch(plain.stdout, /settings\.json|policy-manifest|"command"|onFailure/);
  const dry = run('--project', root, '--dry-run'); assert.equal(dry.status, 0, dry.stderr);
  assert.equal(dry.stdout, plain.stdout);
  assert.deepEqual(readdirSync(root), []);
});
test('CLI: an unknown option is named, a flag combination that cannot be meant is refused, and the three flags that left with the guard pack are refused by name', t => {
  const run = projectCli(t), root = tmp(t), home = tmp(t);
  const unknown = run('--project', root, '--foo'); assert.equal(unknown.status, 1);
  assert.equal(unknown.stderr.trim(), 'EIDOLON INSTALL: Unknown option: --foo');
  for (const [args, re] of [
    [['--project', root, '--dry-run', '--yes'], /--dry-run.*--yes/], [['--project', root, '--dry-run', '--yes', '--expect-plan', '0'.repeat(64)], /--dry-run.*--yes/],
    // Acceptance criterion 2 of the 0.3 spec: each of the two flags names itself, prints the pinned 0.2.0 command and the migration note.
    [['--project', root, '--guards'], /^EIDOLON INSTALL: --guards was removed in 0\.3\b.*references\/hook-generation\.md.*Nothing was written\.\n[\s\S]*npx -y eidolon-hearth@0\.2\.0 \. --unwire[\s\S]*EIDOLON_UPDATE_CHECK[\s\S]*docs\/migrating-from-the-guard-pack\.md/],
    [['--guards'], /--guards was removed in 0\.3/], [['--home', home, '--guards', '--yes'], /--guards was removed in 0\.3[\s\S]*npx -y eidolon-hearth@0\.2\.0 \. --unwire/],
    [['--project', root, '--unwire'], /^EIDOLON INSTALL: --unwire was removed in 0\.3\b[\s\S]*npx -y eidolon-hearth@0\.2\.0 \. --unwire[\s\S]*EIDOLON_UPDATE_CHECK[\s\S]*docs\/migrating-from-the-guard-pack\.md/],
    [['--project', root, '--unwire', '--yes', '--expect-plan', '0'.repeat(64)], /--unwire was removed in 0\.3/], [['--unwire'], /--unwire was removed in 0\.3/],
    [['--project', root, '--work-type', 'standard'], /^EIDOLON INSTALL: --work-type was removed in 0\.3\b/], [['--project', root, '--work-type'], /--work-type was removed in 0\.3/],
  ]) {
    const out = run(...args); assert.equal(out.status, 1, args.join(' ')); assert.match(out.stderr, re, args.join(' ')); assert.equal(out.stdout, '', args.join(' '));
  }
  // The same refusals through the function a wrapper calls: a caller that asks to unwire never gets an install in its place.
  assert.throws(() => planInstall({ project: root, unwire: true }), /--unwire was removed in 0\.3/);
  assert.throws(() => planInstall({ project: root, wireHooks: true }), /--guards was removed in 0\.3[\s\S]*npx -y eidolon-hearth@0\.2\.0 \. --unwire[\s\S]*docs\/migrating-from-the-guard-pack\.md/);
  assert.throws(() => planInstall({ home, unwire: true }), /--unwire was removed in 0\.3/);
  assert.throws(() => planInstall({ project: root, workType: 'standard' }), /--work-type was removed in 0\.3/);
  assert.doesNotThrow(() => planInstall({ project: root, sources: eidolon(t), wireHooks: false, unwire: false }), 'the values an older wrapper passes by default');
  const help = run('--help').stdout;
  assert.doesNotMatch(help, /^--(guards|unwire|work-type) /m, 'none of the three is offered as an option');
  assert.match(help, /--guards, --unwire and --work-type were removed in 0\.3/);
  assert.match(help, /still runs the guard pack of Eidolon 0\.1 or 0\.2 is refused/);
  assert.deepEqual(readdirSync(root), []); assert.deepEqual(readdirSync(home), []);
});

test('an identical installed skill is not a replacement: the plan holds no skill folder and says so', t => {
  const root = tmp(t), sources = eidolon(t);
  install({ project: root, sources, dryRun: false });
  const plan = planInstall({ project: root, sources });
  assert.ok(!plan.items.some(i => i.files), 'the identical skill folder is not in the plan');
  assert.ok(plan.notes.some(n => /\.claude\/skills\/eidolon is already installed and identical/.test(n)), 'the preview says so');
});
test('v0.2 a second default install over an identical one is a no-op that writes nothing', t => {
  const root = tmp(t), sources = eidolon(t);
  install({ project: root, sources, dryRun: false });
  const before = backupsOf(root), result = install({ project: root, sources, dryRun: false });
  assert.equal(result.changed, 0); assert.equal(result.backups, null); assert.deepEqual(backupsOf(root), before);
});
test('v0.2 one changed byte in the installed skill brings the refusal back, and --replace still backs it up', t => {
  const root = tmp(t), sources = eidolon(t);
  install({ project: root, sources, dryRun: false });
  const skill = join(root, '.claude/skills/eidolon/SKILL.md'), original = readFileSync(skill);
  writeFileSync(skill, Buffer.concat([original, Buffer.from(' ')]));
  assert.throws(() => install({ project: root, sources, dryRun: false }), /replace/);
  const result = install({ project: root, sources, replace: true, dryRun: false });
  const backup = JSON.parse(readFileSync(join(result.backups, 'receipt.json'))).changes.find(c => c.path.endsWith('eidolon')).backup;
  assert.deepEqual(readFileSync(join(backup, 'SKILL.md')), Buffer.concat([original, Buffer.from(' ')]), 'the edited copy is kept');
  assert.deepEqual(readFileSync(skill), original, 'the bundle copy is back');
});
test('v0.2 an extra file in the installed skill also counts as different', t => {
  const root = tmp(t), sources = eidolon(t);
  install({ project: root, sources, dryRun: false });
  put(root, '.claude/skills/eidolon/notes.md', 'mine');
  assert.throws(() => install({ project: root, sources, dryRun: false }), /replace/);
});

// ---- The CLI edges (docs/fixes/FIX-2026-12-01-unwire-notes-and-cli-edges.md). Every name starts with "edges". ----

test('edges e: a --project or --home folder that does not exist is refused by name in the installer\'s own words, and nothing is written', t => {
  const run = projectCli(t), base = tmp(t), missing = join(base, 'no-such-folder');
  for (const args of [['--project', missing], ['--project', missing, '--yes'], ['--home', missing]]) {
    const out = run(...args), label = args.join(' ');
    assert.equal(out.status, 1, label); assert.equal(out.stdout, '', label);
    assert.ok(out.stderr.startsWith('EIDOLON INSTALL: ') && out.stderr.includes(missing) && /does not exist/.test(out.stderr), label + ': ' + out.stderr);
    assert.ok(out.stderr.includes(args[0]), label + ': the message names the option');
    assert.doesNotMatch(out.stderr, /ENOENT|realpath/, label);
  }
  assert.throws(() => planInstall({ project: missing }), /does not exist/);
  assert.throws(() => planInstall({ home: missing }), /does not exist/);
  assert.deepEqual(readdirSync(base), []);
  // A regular file in place of the folder is refused at the preview, by name, before any digest is printed.
  const file = join(base, 'a-file.txt'); writeFileSync(file, 'not a folder\n');
  for (const args of [['--project', file], ['--home', file]]) {
    const out = run(...args), label = args.join(' ');
    assert.equal(out.status, 1, label); assert.equal(out.stdout, '', label);
    assert.ok(out.stderr.startsWith('EIDOLON INSTALL: ') && out.stderr.includes(file) && /is not a folder/.test(out.stderr), label + ': ' + out.stderr);
    assert.doesNotMatch(out.stderr, /ENOTDIR|EEXIST/, label);
  }
  assert.deepEqual(readdirSync(base), ['a-file.txt']);
});
test('edges f: a digest that does not match keeps the plan-changed text and adds that the digest may be mistyped', t => {
  const run = projectCli(t), root = tmp(t);
  const out = run('--project', root, '--yes', '--expect-plan', '0'.repeat(64));
  assert.equal(out.status, 1); assert.equal(out.stdout, '');
  assert.match(out.stderr, /^EIDOLON INSTALL: Installation plan changed; review a new preview\b.*mistyped/);
  assert.throws(() => install({ project: root, sources: eidolon(t), dryRun: false, expectedPlan: 'abc' }), /Installation plan changed; review a new preview\b.*mistyped/);
  assert.deepEqual(readdirSync(root), []);
});

// ---- 0.3: an install refuses a project that is still wired to the retired guard pack. The detector has its own file,
// wired-detector.test.mjs; these cases hold the refusal where callers meet it: planInstall, install and the command line. ----
test('0.3 a pack entry in settings.local.json alone is refused, and the message names that file', t => {
  const root = tmp(t), sources = eidolon(t);
  put(root, '.claude/settings.local.json', J({ hooks: JSON.parse(wiredFixture('v0.2.0-guards-settings.json')).hooks }));
  assert.throws(() => planInstall({ project: root, sources }), /\.claude\/settings\.local\.json: PreToolUse \[Bash\|PowerShell\] runs guard-bash\.mjs[\s\S]*Remove the entries in \.claude\/settings\.local\.json by hand/);
});
test('0.3 a project that the 0.2.0 unwire has cleaned installs, and so does one whose hook entries all name files the bundle ships', t => {
  for (const tag of ['v0.2.0-unwired', 'v0.1.3-unwired']) {
    const root = tmp(t), sources = eidolon(t); wire(root, tag);
    const settingsBefore = bytes(root, SETTINGS), manifestBefore = bytes(root, POLICY);
    assert.ok(install({ project: root, sources, dryRun: false }).changed > 0, tag);
    assert.ok(existsSync(join(root, '.claude/skills/eidolon/SKILL.md')), tag);
    assert.deepEqual(bytes(root, SETTINGS), settingsBefore, tag + ': the settings are read, never written');
    assert.deepEqual(bytes(root, POLICY), manifestBefore, tag);
  }
  // A template hook that the bundle ships keeps working after the replace, so its entry does not stop the install.
  const root = tmp(t), src = skillSrc(t, 'eidolon'); put(src, 'hooks/session-save.mjs', '// template\n');
  const entry = file => J({ hooks: { PreCompact: [{ hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PROJECT_DIR}/.claude/skills/eidolon/hooks/' + file] }] }] } });
  put(root, SETTINGS, entry('session-save.mjs'));
  assert.doesNotThrow(() => planInstall({ project: root, sources: [{ name: 'eidolon', source: src }] }));
  put(root, SETTINGS, entry('orient-gate.mjs'));
  assert.throws(() => planInstall({ project: root, sources: [{ name: 'eidolon', source: src }] }), /Not guard pack files, so the unwire leaves their entries: orient-gate\.mjs/);
});
test('0.3 the check is for every install of Eidolon, with --home too: only an install of another skill alone is not refused', t => {
  const root = tmp(t); wire(root, 'v0.2.0-guards');
  // --home PATH replaces PATH/.claude/skills/eidolon exactly as --project does, so it is no way around the refusal.
  assert.throws(() => planInstall({ home: root, sources: eidolon(t) }), /^Error: This folder is still wired to Eidolon hook files[\s\S]*refuses the folder because it is your home folder/);
  assert.throws(() => planInstall({ home: root, sources: eidolon(t), replace: true }), /still wired to Eidolon hook files/);
  assert.doesNotThrow(() => planInstall({ home: tmp(t), sources: eidolon(t) }), 'a home folder whose settings run no retired hook installs');
  assert.doesNotThrow(() => planInstall({ project: root, sources: [{ name: 'sample', source: skillSrc(t) }] }), 'no Eidolon skill is replaced');
  assert.doesNotThrow(() => planInstall({ home: root, sources: [{ name: 'sample', source: skillSrc(t) }] }), 'no Eidolon skill is replaced under --home either');
  // The call that Hearth makes: Eidolon with a second skill, a vendor lock, and wireHooks false.
  const one = skillSrc(t, 'eidolon'), two = skillSrc(t), lock = join(tmp(t), 'lock.json');
  writeFileSync(lock, J({ sources: { eidolon: 'abc1234', sample: 'def5678' }, files: { 'eidolon/SKILL.md': sha(readFileSync(join(one, 'SKILL.md'))), 'sample/SKILL.md': sha(readFileSync(join(two, 'SKILL.md'))) } }));
  const sources = [{ name: 'eidolon', source: one }, { name: 'sample', source: two }];
  assert.throws(() => planInstall({ project: root, sources, lock, wireHooks: false, replace: true }), /still wired to Eidolon hook files/);
  assert.doesNotThrow(() => planInstall({ project: tmp(t), sources, lock, wireHooks: false }), 'the same call on a project that is not wired');
});
test('0.3 CLI: a wired project is refused with exit 1 at the preview, with --yes and with --replace, and nothing is written', t => {
  const run = projectCli(t), root = tmp(t); wire(root, 'v0.1.3');
  const was = fingerprint(root);
  for (const extra of [[], ['--dry-run'], ['--replace'], ['--yes'], ['--yes', '--expect-plan', '0'.repeat(64)], ['--replace', '--yes', '--expect-plan', '0'.repeat(64)]]) {
    const out = run('--project', root, ...extra), label = extra.join(' ');
    assert.equal(out.status, 1, label); assert.equal(out.stdout, '', label);
    assert.match(out.stderr, /^EIDOLON INSTALL: This project is still wired to Eidolon hook files/, label);
    assert.ok(out.stderr.includes("$env:EIDOLON_UPDATE_CHECK = '0'; npx -y eidolon-hearth@0.2.0 . --unwire"), label);
    assert.doesNotMatch(out.stderr, /[0-9a-f]{64}/, label + ': no digest is printed');
  }
  // The same folder through --home: refused in the same way, and the text does not call it a project.
  for (const extra of [[], ['--replace'], ['--replace', '--yes', '--expect-plan', '0'.repeat(64)]]) {
    const out = run('--home', root, ...extra), label = '--home ' + extra.join(' ');
    assert.equal(out.status, 1, label); assert.equal(out.stdout, '', label);
    assert.match(out.stderr, /^EIDOLON INSTALL: This folder is still wired to Eidolon hook files/, label);
  }
  assert.equal(fingerprint(root), was);
});

// ---- Ported from hooks/review-hardening.test.mjs (the 2026-09-09 review); that file left with the guard pack. ----
test('R11 destination drift since preview preserves the human update', t => {
  const root = tmp(t); put(root, 'CLAUDE.md', 'original\n'); const plan = planInstall({ project: root }); put(root, 'CLAUDE.md', 'human update\n');
  assert.throws(() => applyPlan(plan, { dryRun: false }), /changed/); assert.equal(readFileSync(join(root, 'CLAUDE.md'), 'utf8'), 'human update\n');
});
test('R11 source drift and plan mutation invalidate approval', t => {
  const root = tmp(t), src = tmp(t); put(src, 'SKILL.md', '---\nname: sample\ndescription: example\n---\n');
  const plan = planInstall({ home: root, sources: [{ name: 'sample', source: src }] }); put(src, 'README.md', 'new source');
  assert.throws(() => applyPlan(plan, { dryRun: false }), /source changed/);
  const fresh = planInstall({ home: root, sources: [{ name: 'sample', source: src }] }); fresh.items[0].files.set('extra.txt', { bytes: Buffer.from('altered'), mode: 0o644 });
  assert.throws(() => applyPlan(fresh, { dryRun: false }), /plan changed/);
});
