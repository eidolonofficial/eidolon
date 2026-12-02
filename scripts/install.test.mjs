import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, dirname, join, parse, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpdir, userInfo } from 'node:os';
import { spawnSync } from 'node:child_process';
import { install as installOnce, planInstall, applyPlan, fingerprint } from './install.mjs';
import { manifestAt, evalManagedState } from '../hooks/policy-manifest.mjs';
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
test('--guards: a project install writes the Claude skill, hooks and instructions only', t => {
  const root = tmp(t); const result = install({ project: root, wireHooks: true, dryRun: false }); assert.ok(result.changed > 0);
  assert.ok(existsSync(join(root, '.claude/skills/eidolon/SKILL.md')));
  assert.ok(!existsSync(join(root, '.agents')) && !existsSync(join(root, 'AGENTS.md')));
  const claude = readFileSync(join(root, 'CLAUDE.md'), 'utf8'); assert.match(claude, /## Eidolon for Claude Code/);
  const matchers = settings(root).hooks.PreToolUse.map(g => g.matcher);
  assert.deepEqual(matchers, ['Bash|PowerShell', 'Write|Edit|MultiEdit|NotebookEdit', 'Agent|Task']);
  assert.equal(readFileSync(join(root, '.claude/eidolon-manifest.yaml'), 'utf8'), 'version: 1\npolicy_manifest: .eidolon/policy-manifest.json\n');
  assert.ok(existsSync(join(root, '.eidolon/policy-manifest.json')), 'the stub names a manifest that was written');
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
test('--guards: unrelated instructions and hook configuration survive', t => {
  const root = tmp(t); const custom = { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo keep' }] };
  put(root, 'CLAUDE.md', 'My Claude rules.\n');
  put(root, '.claude/settings.json', JSON.stringify({ custom: 1, hooks: { PreToolUse: [custom] } }));
  install({ project: root, wireHooks: true, dryRun: false });
  const conf = settings(root); assert.deepEqual(conf.hooks.PreToolUse[0], custom); assert.equal(conf.custom, 1);
  assert.match(readFileSync(join(root, 'CLAUDE.md'), 'utf8'), /^My Claude rules/);
});
test('--guards: reinstall is idempotent and does not duplicate hooks', t => {
  const root = tmp(t); install({ project: root, wireHooks: true, dryRun: false });
  const count = settings(root).hooks.PreToolUse.length;
  const result = install({ project: root, wireHooks: true, dryRun: false, replace: true }); assert.equal(result.changed, 0);
  assert.equal(settings(root).hooks.PreToolUse.length, count);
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
test('--guards: installed Claude hook executes from a nested working directory', t => {
  const root = tmp(t); install({ project: root, wireHooks: true, dryRun: false }); mkdirSync(join(root, 'nested'));
  const guard = join(root, '.claude/skills/eidolon/hooks/guard-bash.mjs');
  const out = spawnSync(process.execPath, [guard, '--project', root], { cwd: join(root, 'nested'), encoding: 'utf8',
    input: JSON.stringify({ cwd: join(root, 'nested'), session_id: 'test', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'echo hello' } }) });
  assert.equal(out.status, 0, out.stderr);
});
test('CLI rejects unknown arguments, including the removed --host, without creating output', t => {
  const root = tmp(t);
  for (const extra of [['--host', 'other'], ['--bogus', 'x']]) {
    const out = spawnSync(process.execPath, [script, '--project', root, ...extra, '--yes'], { encoding: 'utf8' });
    assert.equal(out.status, 1); assert.deepEqual(readdirSync(root), []);
    assert.equal(out.stderr.trim(), 'EIDOLON INSTALL: Unknown option: ' + extra[0], 'the message names the option');
  }
});
test('--guards: generated command runs as written', t => {
  const root = tmp(t); install({ project: root, wireHooks: true, dryRun: false });
  const handler = settings(root).hooks.PreToolUse[0].hooks[0];
  const input = JSON.stringify({ cwd: root, session_id: 'shell-test', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'echo hello' } });
  const args = handler.args.map(a => a.replaceAll('${CLAUDE_PROJECT_DIR}', root));
  const result = spawnSync(handler.command, args, { input, encoding: 'utf8', cwd: root });
  assert.equal(result.status, 0, result.stderr);
});
test('--guards: bootstrap blocks if a required policy module is unavailable', t => {
  const root = tmp(t); install({ project: root, wireHooks: true, dryRun: false });
  rmSync(join(root, '.claude/skills/eidolon/hooks/suite-evaluators.mjs'));
  const result = spawnSync(process.execPath, [join(root, '.claude/skills/eidolon/hooks/guard-bash.mjs'), '--project', root], {
    input: JSON.stringify({ cwd: root, session_id: 'test', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'echo hello' } }), encoding: 'utf8' });
  assert.equal(result.status, 2); assert.equal(result.stdout, '');
});
const PROJECT = '${CLAUDE_PROJECT_DIR}';
const allHandlers = conf => Object.values(conf.hooks).flatMap(groups => groups.flatMap(g => g.hooks));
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
test('I3 --guards: generated hooks are portable, carry no absolute runtime path, and leave subagent depth and effort unset', t => {
  const root = tmp(t); install({ project: root, wireHooks: true, dryRun: false });
  const text = readFileSync(join(root, '.claude/settings.json'), 'utf8'), conf = JSON.parse(text);
  const handlers = allHandlers(conf); assert.equal(handlers.length, 6);
  for (const h of handlers) {
    assert.equal(h.command, 'node');
    assert.deepEqual(h.args, [PROJECT + '/.claude/skills/eidolon/hooks/' + basename(h.args[0]), '--project', PROJECT]);
  }
  assert.deepEqual(handlers.map(h => basename(h.args[0])), ['guard-bash.mjs', 'guard-write.mjs', 'guard-dispatch.mjs', 'post-tool-entry.mjs', 'subagent-start.mjs', 'subagent-stop.mjs']);
  assert.deepEqual(Object.keys(conf.hooks), ['PreToolUse', 'PostToolUse', 'SubagentStart', 'SubagentStop']);
  assert.ok(!text.includes(JSON.stringify(process.execPath).slice(1, -1)) && !text.includes(userInfo().username) && !text.includes(JSON.stringify(root).slice(1, -1)));
  assert.equal(conf.env, undefined); assert.equal(conf.effortLevel, undefined); assert.equal(conf.maxEffortLevel, undefined);
  assert.deepEqual(Object.keys(conf).sort(), ['hooks', 'permissions'], 'the wiring adds hooks and permissions and no other key');
  const manifest = JSON.parse(readFileSync(join(root, '.eidolon/policy-manifest.json'), 'utf8'));
  assert.ok(manifest.configurations[0].handlers.every(k => JSON.parse(k).handler.command === 'node'));
});
test('I3 --guards: existing env and effort settings are kept as they are, and none is added', t => {
  const root = tmp(t); put(root, '.claude/settings.json', JSON.stringify({ model: 'keep', env: { FOO: 'bar' }, effortLevel: 'low' }));
  install({ project: root, wireHooks: true, dryRun: false });
  const conf = settings(root); assert.equal(conf.model, 'keep');
  assert.deepEqual(conf.env, { FOO: 'bar' }); assert.equal(conf.effortLevel, 'low'); assert.equal(conf.maxEffortLevel, undefined);
});
test('I3 --guards: every Bash git deny rule has a PowerShell mirror', t => {
  const root = tmp(t); install({ project: root, wireHooks: true, dryRun: false });
  const deny = settings(root).permissions.deny, git = deny.filter(r => r.startsWith('Bash(git'));
  assert.ok(git.length >= 6);
  for (const rule of git) assert.ok(deny.includes(rule.replace('Bash(', 'PowerShell(')), rule);
});
test('I5 --guards: reinstall replaces owned hook groups in place and leaves foreign entries alone', t => {
  const root = tmp(t), foreign = { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo keep' }] };
  put(root, '.claude/settings.json', JSON.stringify({ hooks: { PreToolUse: [foreign] } }));
  install({ project: root, wireHooks: true, dryRun: false });
  const path = join(root, '.claude/settings.json'), conf = settings(root);
  for (const h of allHandlers(conf)) if (h.command === 'node') h.command = '/opt/elsewhere/node';
  conf.hooks.PreToolUse.push({ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo after' }] });
  writeFileSync(path, JSON.stringify(conf, null, 2) + '\n');
  install({ project: root, wireHooks: true, dryRun: false, replace: true });
  const next = settings(root), owned = ['guard-bash.mjs', 'guard-write.mjs', 'guard-dispatch.mjs', 'post-tool-entry.mjs', 'subagent-start.mjs', 'subagent-stop.mjs'];
  const mine = allHandlers(next).filter(h => owned.includes(basename(h.args?.[0] ?? '')));
  assert.equal(mine.length, 6); assert.ok(mine.every(h => h.command === 'node'));
  assert.deepEqual(next.hooks.PreToolUse.map(g => g.matcher), ['Bash', 'Bash|PowerShell', 'Write|Edit|MultiEdit|NotebookEdit', 'Agent|Task', 'Bash']);
  assert.deepEqual(next.hooks.PreToolUse[0], foreign); assert.equal(next.hooks.PreToolUse[4].hooks[0].command, 'echo after');
  assert.equal(next.hooks.PostToolUse.length, 1); assert.equal(next.hooks.SubagentStart.length, 1); assert.equal(next.hooks.SubagentStop.length, 1);
});
test('I6 --guards: a failure between two renames restores prior targets, removes new ones, and journals the phase', t => {
  const root = tmp(t); put(root, 'CLAUDE.md', 'rules\n'); put(root, '.claude/settings.json', '{"custom":1}');
  const plan = planInstall({ project: root, wireHooks: true }); let seen;
  const afterRename = ({ path, step }) => {
    if (step !== 'install' || !path.endsWith('settings.json')) return;
    seen = journalOf(root);
    throw Error('injected failure');
  };
  assert.throws(() => applyPlan(plan, { dryRun: false, afterRename }), /injected failure/);
  assert.equal(seen.phase, 'applying'); assert.ok(seen.changes.some(c => c.path.endsWith('settings.json') && c.phase === 'installed'));
  assert.equal(readFileSync(join(root, '.claude/settings.json'), 'utf8'), '{"custom":1}');
  assert.equal(readFileSync(join(root, 'CLAUDE.md'), 'utf8'), 'rules\n');
  for (const gone of ['.claude/skills', '.eidolon/policy-manifest.json', '.claude/eidolon-manifest.yaml', '.gitignore', '.eidolon/install.lock']) assert.ok(!existsSync(join(root, gone)), gone);
  assert.equal(journalOf(root).phase, 'rolled-back');
});
test('I6 --guards: the lock is retained only when recovery is incomplete', t => {
  const root = tmp(t); put(root, '.claude/settings.json', '{"custom":1}');
  const plan = planInstall({ project: root, wireHooks: true });
  const afterRename = ({ path, step }) => { if (step === 'install' && path.endsWith('settings.json')) { writeFileSync(path, 'concurrent'); throw Error('injected failure'); } };
  assert.throws(() => applyPlan(plan, { dryRun: false, afterRename }), /manual recovery/);
  assert.ok(existsSync(join(root, '.eidolon/install.lock')));
  assert.equal(readFileSync(join(root, '.claude/settings.json'), 'utf8'), 'concurrent');
  assert.equal(journalOf(root).phase, 'recovery-required');
});
// I7 and I8 ran against a wired install before v0.2; they hold with and without --guards.
test('I7 an identical reinstall reports changed 0 and creates no backup', t => {
  for (const wireHooks of [false, true]) {
    const root = tmp(t); install({ project: root, wireHooks, dryRun: false });
    const before = backupsOf(root), result = install({ project: root, wireHooks, dryRun: false, replace: true });
    assert.equal(result.changed, 0); assert.equal(result.backups, null); assert.deepEqual(backupsOf(root), before);
    assert.ok(!existsSync(join(root, '.eidolon/install.lock')));
  }
});
test('I8 a failed apply removes directories it created and keeps pre-existing ones', t => {
  for (const wireHooks of [false, true]) {
    const root = tmp(t); mkdirSync(join(root, '.claude'));
    const plan = planInstall({ project: root, wireHooks });
    assert.throws(() => applyPlan(plan, { dryRun: false, beforeCommit: () => { throw Error('boom'); } }), /boom/);
    assert.deepEqual(readdirSync(root), ['.claude']); assert.deepEqual(readdirSync(join(root, '.claude')), []);
  }
});
test('I9 a SKILL.md in the source is never swapped for a host variant, and no dead protections remain', t => {
  const home = tmp(t), src = tmp(t);
  put(src, 'SKILL.md', 'real skill\n'); put(src, 'references/claude-workflow.md', 'variant\n');
  install({ home, sources: [{ name: 'sample', source: src }], dryRun: false });
  assert.equal(readFileSync(join(home, '.claude/skills/sample/SKILL.md'), 'utf8'), 'real skill\n');
  const code = readFileSync(script, 'utf8');
  assert.doesNotMatch(code, /\.agents|security-grader|security-attestation|claude-workflow/i);
  const root = tmp(t); install({ project: root, wireHooks: true, dryRun: false });
  assert.doesNotMatch(readFileSync(join(root, '.eidolon/policy-manifest.json'), 'utf8') + readFileSync(join(root, '.claude/settings.json'), 'utf8'), /security-grader|security-attestation/);
});

// ---- F1 to F12: execution-review fixes. Every fixture lives under the OS temp directory with a fake HOME. ----
const J = JSON.stringify, sha = bytes => createHash('sha256').update(bytes).digest('hex');
// An eidolon fixture ships the six hook files that --guards wires (F14).
const skillSrc = (t, name = 'sample') => { const s = tmp(t); put(s, 'SKILL.md', '---\nname: ' + name + '\ndescription: fixture\n---\n'); if (name === 'eidolon') for (const h of ['guard-bash', 'guard-write', 'guard-dispatch', 'post-tool-entry', 'subagent-start', 'subagent-stop']) put(s, 'hooks/' + h + '.mjs', '// stub\n'); return s; };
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
test('F3 --guards: a foreign handler that merely shares an owned basename survives reinstall', t => {
  const root = tmp(t), sources = [{ name: 'eidolon', source: skillSrc(t, 'eidolon') }];
  const foreign = { matcher: 'Bash', hooks: [{ type: 'command', command: 'node', args: ['old/hooks/guard-bash.mjs'] }] };
  put(root, '.claude/settings.json', J({ hooks: { PreToolUse: [foreign] } }));
  install({ project: root, sources, wireHooks: true, dryRun: false });
  install({ project: root, sources, wireHooks: true, dryRun: false, replace: true });
  assert.deepEqual(settings(root).hooks.PreToolUse[0], foreign);
});
test('F6 a project that contains the home directory, or a filesystem root, is refused', t => {
  const parent = tmp(t), home = join(parent, 'home'), sources = [{ name: 'eidolon', source: skillSrc(t, 'eidolon') }]; mkdirSync(home);
  withHome(home, () => assert.throws(() => planInstall({ project: parent, sources }), /home directory/));
  withHome(home, () => assert.throws(() => planInstall({ project: parse(parent).root, sources }), /filesystem root/));
});
test('F7 --guards: an existing disableAllHooks true is refused, naming the key', t => {
  const root = tmp(t), sources = [{ name: 'eidolon', source: skillSrc(t, 'eidolon') }];
  put(root, '.claude/settings.json', J({ disableAllHooks: true }));
  assert.throws(() => planInstall({ project: root, sources, wireHooks: true }), /disableAllHooks/);
});
test('F8 --guards: a non-array permissions.deny and a non-object env are refused, naming the key', t => {
  const root = tmp(t), sources = [{ name: 'eidolon', source: skillSrc(t, 'eidolon') }];
  put(root, '.claude/settings.json', J({ permissions: { deny: 'Bash(rm)' } }));
  assert.throws(() => planInstall({ project: root, sources, wireHooks: true }), /permissions\.deny/);
  put(root, '.claude/settings.json', J({ env: 'FOO=1' }));
  assert.throws(() => planInstall({ project: root, sources, wireHooks: true }), /\benv\b/);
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
  for (const f of ['confined-path.mjs', 'policy-manifest.mjs', 'operation.mjs', 'trusted-exe.mjs']) copyFileSync(join(source, 'hooks', f), join(base, 'hooks', f));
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

// ---- v0.2: the default install wires nothing, --guards wires the pack, --unwire takes it out ----
// These fixtures use a stub bundle, so they read no file that another change can touch.
const eidolon = t => [{ name: 'eidolon', source: skillSrc(t, 'eidolon') }];
const foreignGroup = { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo keep' }] };
const SETTINGS = '.claude/settings.json', POLICY = '.eidolon/policy-manifest.json', STUB_FILE = '.claude/eidolon-manifest.yaml';
const WIRED_STUB = 'version: 1\npolicy_manifest: .eidolon/policy-manifest.json\n';
const bytes = (root, path) => readFileSync(join(root, path));
const text = (root, path) => readFileSync(join(root, path), 'utf8');
const receiptOf = result => JSON.parse(readFileSync(join(result.backups, 'receipt.json'), 'utf8'));
const digestIn = out => out.stdout.match(/To apply exactly this plan: --yes --expect-plan ([0-9a-f]{64})/)?.[1];
// A plan is compared by its paths: a failed comparison of whole items would print every bundled file.
const pathsOf = plan => plan.items.map(i => i.path);
// A copy of the installer beside a stub bundle: the CLI under test reads only that copy.
function projectCli(t) {
  const base = skillSrc(t, 'eidolon'), env = fakeEnv(t); mkdirSync(join(base, 'scripts'));
  copyFileSync(script, join(base, 'scripts/install.mjs'));
  for (const f of ['confined-path.mjs', 'policy-manifest.mjs', 'operation.mjs', 'trusted-exe.mjs']) copyFileSync(join(source, 'hooks', f), join(base, 'hooks', f));
  return (...a) => spawnSync(process.execPath, [join(base, 'scripts/install.mjs'), ...a], { encoding: 'utf8', env });
}

test('v0.2 a default install leaves an existing settings.json byte-identical and writes no wiring', t => {
  const root = tmp(t), sources = eidolon(t);
  const body = '{ "custom": 1,\r\n\t"env": {"CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH": "5"}, "effortLevel": "low", "maxEffortLevel": "high",\n  "hooks": {"PreToolUse": [' + J(foreignGroup) + ']}, "permissions": {"deny": ["Read(./.env)"]} }';
  put(root, SETTINGS, body);
  const preview = install({ project: root, sources });
  for (const absent of [SETTINGS, POLICY]) assert.ok(!preview.paths.includes(join(root, absent)), absent + ' is not in the plan');
  assert.ok(!('notes' in preview), 'an install result has the shape it had before; only an unwire carries notes');
  install({ project: root, sources, dryRun: false });
  assert.deepEqual(bytes(root, SETTINGS), Buffer.from(body));
  assert.ok(!existsSync(join(root, POLICY)));
  assert.equal(text(root, STUB_FILE), 'version: 1\n', 'the stub names no policy manifest');
  assert.ok(existsSync(join(root, '.claude/skills/eidolon/SKILL.md')));
});
test('v0.2 the wiring refusals apply only under --guards: a default install reads neither the settings nor the policy manifest', t => {
  const sources = eidolon(t);
  for (const [file, body, re] of [
    [SETTINGS, J({ disableAllHooks: true }), /disableAllHooks/], ['.claude/settings.local.json', J({ disableAllHooks: true }), /settings\.local\.json/],
    [SETTINGS, '{not json', /settings\.json/], [SETTINGS, J({ hooks: { PreToolUse: [null] } }), /PreToolUse/],
    [SETTINGS, J({ permissions: { deny: 'Bash(rm)' } }), /permissions\.deny/], [POLICY, '[]', /policy-manifest\.json/],
  ]) {
    const root = tmp(t); put(root, file, body);
    assert.throws(() => planInstall({ project: root, sources, wireHooks: true }), re, body);
    install({ project: root, sources, dryRun: false });
    assert.equal(text(root, file), body, body);
  }
  const bare = [{ name: 'eidolon', source: skillSrc(t) }], root = tmp(t);
  assert.throws(() => planInstall({ project: root, sources: bare, wireHooks: true }), /lacks hook files/);
  assert.doesNotThrow(() => planInstall({ project: root, sources: bare }));
});
test('v0.2 a default reinstall over a wired install leaves the wiring in place until --unwire', t => {
  const root = tmp(t), sources = eidolon(t), files = [SETTINGS, POLICY, STUB_FILE];
  install({ project: root, sources, wireHooks: true, dryRun: false });
  const was = files.map(f => bytes(root, f));
  assert.equal(install({ project: root, sources, replace: true, dryRun: false }).changed, 0);
  assert.deepEqual(files.map(f => bytes(root, f)), was);
});
test('v0.2 the stub follows the wiring: --guards over a default install makes it name the policy manifest, and --unwire takes the line out again', t => {
  const root = tmp(t), sources = eidolon(t), full = '# written by setup\nversion: "0.1.0"\n';
  install({ project: root, sources, dryRun: false });
  assert.equal(text(root, STUB_FILE), 'version: 1\n');
  install({ project: root, sources, wireHooks: true, replace: true, dryRun: false });
  assert.equal(text(root, STUB_FILE), WIRED_STUB); assert.ok(existsSync(join(root, POLICY)));
  install({ project: root, unwire: true, dryRun: false });
  assert.equal(text(root, STUB_FILE), 'version: 1\n');
  writeFileSync(join(root, STUB_FILE), full);
  install({ project: root, sources, wireHooks: true, replace: true, dryRun: false });
  assert.equal(text(root, STUB_FILE), full, 'a manifest that setup wrote is never replaced by the stub');
});
test('v0.2 CLI: the default preview shows no hooks, --guards shows six, and --dry-run is that same preview', t => {
  const run = projectCli(t), root = tmp(t);
  const plain = run('--project', root); assert.equal(plain.status, 0, plain.stderr);
  assert.doesNotMatch(plain.stdout, /settings\.json|policy-manifest|"command"|onFailure/);
  const guards = run('--project', root, '--guards'); assert.equal(guards.status, 0, guards.stderr);
  for (const line of ['"command": "node"', '"onFailure": "block"', '"timeout": 20']) assert.equal(guards.stdout.split(line).length - 1, 6, line);
  assert.doesNotMatch(guards.stdout, /effortLevel|CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH|overwrit/i);
  for (const args of [['--project', root], ['--project', root, '--guards']]) {
    const dry = run(...args, '--dry-run'); assert.equal(dry.status, 0, dry.stderr);
    assert.equal(dry.stdout, run(...args).stdout, args.join(' '));
  }
  assert.deepEqual(readdirSync(root), []);
});
test('v0.2 CLI: an unknown option is named, and flag combinations that cannot be meant are refused before anything is written', t => {
  const run = projectCli(t), root = tmp(t), home = tmp(t);
  const unknown = run('--project', root, '--foo'); assert.equal(unknown.status, 1);
  assert.equal(unknown.stderr.trim(), 'EIDOLON INSTALL: Unknown option: --foo');
  for (const [args, re] of [
    [['--project', root, '--dry-run', '--yes'], /--dry-run.*--yes/], [['--project', root, '--dry-run', '--yes', '--expect-plan', '0'.repeat(64)], /--dry-run.*--yes/],
    [['--project', root, '--unwire', '--guards'], /--unwire .*cannot be combined with --guards, --home, --replace or --lock/],
    [['--project', root, '--unwire', '--replace'], /--unwire .*cannot be combined with --guards, --home, --replace or --lock/],
    [['--home', home, '--unwire'], /--unwire .*cannot be combined with --guards, --home, --replace or --lock/], [['--unwire'], /--unwire needs --project/],
    [['--home', home, '--guards'], /--guards.* needs --project/], [['--guards'], /--guards.* needs --project/],
  ]) {
    const out = run(...args); assert.equal(out.status, 1, args.join(' ')); assert.match(out.stderr, re, args.join(' ')); assert.equal(out.stdout, '', args.join(' '));
  }
  assert.throws(() => planInstall({ project: root, unwire: true, wireHooks: true }), /--unwire/);
  assert.throws(() => planInstall({ project: root, unwire: true, replace: true }), /--unwire/);
  assert.throws(() => planInstall({ home, unwire: true }), /--unwire/);
  assert.deepEqual(readdirSync(root), []); assert.deepEqual(readdirSync(home), []);
});
test('v0.2 --guards then --unwire returns settings.json to the value it had before, with the foreign handler and the deny rule a person wrote', t => {
  const rich = { custom: 1, env: { KEEP: 'me' }, effortLevel: 'low', hooks: { PreToolUse: [foreignGroup], Stop: [] }, permissions: { allow: ['Bash(ls *)'], deny: ['Read(./.env)'] } };
  for (const before of [rich, { custom: 1 }, null]) {
    const root = tmp(t), sources = eidolon(t), label = J(before);
    if (before) put(root, SETTINGS, J(before));
    install({ project: root, sources, wireHooks: true, dryRun: false });
    const wired = settings(root), wiredBytes = bytes(root, SETTINGS);
    assert.equal(allHandlers(wired).filter(h => h.command === 'node').length, 6, label);
    assert.ok(wired.permissions.deny.includes('Write(**/.eidolon/policy-manifest.json)'), label);
    const preview = install({ project: root, unwire: true });
    assert.equal(preview.dryRun, true, label); assert.deepEqual(bytes(root, SETTINGS), wiredBytes, 'the preview writes nothing: ' + label);
    assert.ok(preview.notes.some(n => /before 0\.2/.test(n) && ['effortLevel', 'maxEffortLevel', 'env.CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH'].every(k => n.includes(k)) && !n.includes('\n')), J(preview.notes));
    assert.deepEqual(applyPlan(planInstall({ project: root, unwire: true })).notes, preview.notes, 'a wrapper that binds the plan object gets the notes too');
    const result = install({ project: root, unwire: true, dryRun: false });
    assert.deepEqual(settings(root), before ?? {}, label);
    assert.deepEqual(manifestAt(root).configurations, [], 'the rewritten manifest is valid and lists nothing: ' + label);
    assert.equal(text(root, STUB_FILE), 'version: 1\n', label);
    const kept = receiptOf(result).changes.find(c => c.path === join(root, SETTINGS));
    assert.deepEqual(readFileSync(kept.backup), wiredBytes, 'the wired settings are kept as a backup: ' + label);
    assert.ok(existsSync(join(root, '.claude/skills/eidolon/hooks/guard-bash.mjs')), 'the skill files stay: ' + label);
    assert.match(text(root, 'CLAUDE.md'), /^<!-- eidolon:begin -->$/m, label); assert.match(text(root, '.gitignore'), /^# eidolon:begin$/m, label);
    assert.deepEqual(pathsOf(planInstall({ project: root, unwire: true })), [], 'a second unwire finds nothing: ' + label);
  }
});
test('v0.2 a floor rule the person already had survives --guards then --unwire, and the guards still require it while wired', t => {
  const root = tmp(t), sources = eidolon(t), own = 'Bash(git push --force *)', before = { permissions: { deny: [own, 'Read(./.env)'] } };
  put(root, SETTINGS, J(before));
  const guards = () => install({ project: root, sources, wireHooks: true, replace: true, dryRun: false });
  guards(); install({ project: root, unwire: true, dryRun: false });
  assert.deepEqual(settings(root), before, 'the rule was there before the pack, so --unwire leaves it');
  guards();
  const entry = manifestAt(root).configurations[0];
  assert.ok(entry.deny.includes(own), 'the manifest still lists the whole floor, so the guards require the rule while wired');
  assert.deepEqual(entry.denyBefore, [own], 'and it records which floor rules were there before');
  assert.equal(evalManagedState({ cwd: root }), null, 'the wired guards accept that manifest');
  assert.equal(guards().changed, 0, 'a reinstall keeps the record');
  const notes = install({ project: root, unwire: true }).notes;
  assert.ok(notes.some(n => n.includes(own) && /stay/.test(n) && !n.includes('Read(./.env)')), 'the preview names the floor rule it leaves: ' + J(notes));
  install({ project: root, unwire: true, dryRun: false });
  assert.deepEqual(settings(root), before);
  // The pack wired again after its policy manifest was lost: nothing records which rules it added, so the whole floor stays, and the preview says so.
  guards(); rmSync(join(root, POLICY)); guards();
  const floor = manifestAt(root).configurations[0].deny, left = install({ project: root, unwire: true }).notes;
  assert.ok(floor.length > 1 && left.some(n => floor.every(rule => n.includes(rule))), J(left));
  install({ project: root, unwire: true, dryRun: false });
  assert.deepEqual(settings(root), { permissions: { deny: [own, 'Read(./.env)', ...floor.filter(rule => rule !== own)] } });
});
test('v0.2 --unwire keeps a foreign handler that sits inside an Eidolon group, with the group and its matcher, and keeps a deny rule added later', t => {
  const root = tmp(t), sources = eidolon(t);
  install({ project: root, sources, wireHooks: true, dryRun: false });
  const conf = settings(root), mine = { type: 'command', command: 'echo mine' };
  conf.hooks.PreToolUse[0].hooks.push(mine); conf.permissions.deny.push('Read(./secrets/**)');
  writeFileSync(join(root, SETTINGS), J(conf, null, 2));
  writeFileSync(join(root, STUB_FILE), WIRED_STUB.replaceAll('\n', '\r\n'));
  install({ project: root, unwire: true, dryRun: false });
  assert.deepEqual(settings(root), { hooks: { PreToolUse: [{ matcher: 'Bash|PowerShell', hooks: [mine] }] }, permissions: { deny: ['Read(./secrets/**)'] } });
  assert.equal(text(root, STUB_FILE), 'version: 1\n', 'a stub checked out with CRLF is still the stub');
});
test('v0.2 --unwire with a manifest removes exactly what it lists: an Eidolon handler edited by hand stays and is named, and a full manifest file is left alone', t => {
  const root = tmp(t), sources = eidolon(t), full = '# written by setup\nversion: "0.1.0"\nartifacts: []\n';
  install({ project: root, sources, wireHooks: true, dryRun: false });
  const conf = settings(root); conf.hooks.PreToolUse[0].hooks[0].timeout = 60;
  writeFileSync(join(root, SETTINGS), J(conf, null, 2)); writeFileSync(join(root, STUB_FILE), full);
  const preview = install({ project: root, unwire: true });
  assert.ok(preview.notes.some(n => n.includes('guard-bash.mjs') && /not list/i.test(n)), J(preview.notes));
  assert.ok(preview.notes.some(n => n.includes('eidolon-manifest.yaml') && /left/i.test(n)), J(preview.notes));
  install({ project: root, unwire: true, dryRun: false });
  assert.deepEqual(settings(root), { hooks: { PreToolUse: [conf.hooks.PreToolUse[0]] } });
  assert.equal(text(root, STUB_FILE), full);
});
test('v0.2 --unwire without a policy manifest removes only the handlers at Eidolon hook paths, leaves every deny rule and says so', t => {
  const root = tmp(t), sources = eidolon(t), lookalike = { matcher: 'Bash', hooks: [{ type: 'command', command: 'node', args: ['old/hooks/guard-bash.mjs'] }] };
  put(root, SETTINGS, J({ hooks: { PreToolUse: [foreignGroup, lookalike] }, permissions: { deny: ['Read(./.env)'] } }));
  install({ project: root, sources, wireHooks: true, dryRun: false });
  const wired = settings(root); rmSync(join(root, POLICY));
  const preview = install({ project: root, unwire: true });
  assert.ok(preview.notes.some(n => /no .*policy-manifest\.json/i.test(n) && /deny rules/i.test(n)), J(preview.notes));
  install({ project: root, unwire: true, dryRun: false });
  const next = settings(root);
  assert.deepEqual(next.hooks, { PreToolUse: [foreignGroup, lookalike] });
  assert.deepEqual(next.permissions.deny, wired.permissions.deny, 'the deny floor cannot be told from the rules a person wrote, so all of it stays');
  assert.ok(!existsSync(join(root, POLICY)), 'no manifest is created');
  assert.equal(text(root, STUB_FILE), 'version: 1\n');
});
test('v0.2 the installed copy of the installer can unwire an install whose policy manifest is gone', t => {
  const run = projectCli(t), root = tmp(t), env = fakeEnv(t);
  assert.equal(run('--project', root, '--guards', '--yes', '--expect-plan', digestIn(run('--project', root, '--guards'))).status, 0);
  rmSync(join(root, POLICY));
  const own = (...a) => spawnSync(process.execPath, [join(root, '.claude/skills/eidolon/scripts/install.mjs'), '--project', root, '--unwire', ...a], { encoding: 'utf8', env, cwd: root });
  const preview = own(); assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /^NOTE: No \.eidolon\/policy-manifest\.json was found.*deny rules are left/m);
  assert.equal(own('--yes', '--expect-plan', digestIn(preview)).status, 0);
  const conf = settings(root);
  assert.equal(conf.hooks, undefined, 'the six handlers are gone'); assert.ok(conf.permissions.deny.length > 0, 'the deny rules are left');
});
test('v0.2 --unwire with nothing wired says so and writes nothing, on a bare folder and on a default install', t => {
  const bare = tmp(t), plan = planInstall({ project: bare, unwire: true }), run = projectCli(t);
  assert.deepEqual(pathsOf(plan), []);
  assert.equal(install({ project: bare, unwire: true, dryRun: false }).changed, 0);
  // An empty plan applies nothing, so a digest that does not match it gets the same answer as the preview.
  for (const extra of [[], ['--yes', '--expect-plan', plan.digest], ['--yes', '--expect-plan', '0'.repeat(64)]]) {
    const out = run('--project', bare, '--unwire', ...extra); assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /nothing is wired/i); assert.match(out.stdout, /nothing was written/i); assert.match(out.stdout, /before 0\.2/);
  }
  assert.deepEqual(readdirSync(bare), []);
  const root = tmp(t), sources = eidolon(t);
  put(root, SETTINGS, J({ hooks: { PreToolUse: [foreignGroup], Stop: null }, permissions: { deny: ['Read(./.env)'] } }));
  install({ project: root, sources, dryRun: false });
  const was = fingerprint(root);
  assert.deepEqual(pathsOf(planInstall({ project: root, unwire: true })), []);
  install({ project: root, unwire: true, dryRun: false });
  assert.equal(fingerprint(root), was);
});
test('v0.2 CLI --unwire previews by default, applies only the previewed digest and leaves a journal', t => {
  const run = projectCli(t), root = tmp(t);
  assert.equal(run('--project', root, '--guards', '--yes', '--expect-plan', digestIn(run('--project', root, '--guards'))).status, 0);
  const wired = bytes(root, SETTINGS);
  const preview = run('--project', root, '--unwire'); assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /^EIDOLON UNWIRE PREVIEW \(nothing written\)$/m);
  assert.match(preview.stdout, /^NOTE: .*before 0\.2.*effortLevel.*maxEffortLevel.*env\.CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH.*$/m);
  assert.match(preview.stdout, /^ +\| --- a\/\.claude\/settings\.json$/m);
  assert.equal(run('--project', root, '--unwire', '--dry-run').stdout, preview.stdout, '--dry-run is that same preview');
  assert.deepEqual(bytes(root, SETTINGS), wired);
  const refused = run('--project', root, '--unwire', '--yes'); assert.equal(refused.status, 1);
  assert.match(refused.stderr, /preview first/i); assert.doesNotMatch(refused.stderr, /[0-9a-f]{64}/);
  assert.equal(run('--project', root, '--unwire', '--yes', '--expect-plan', '0'.repeat(64)).status, 1);
  assert.deepEqual(bytes(root, SETTINGS), wired);
  const applied = run('--project', root, '--unwire', '--yes', '--expect-plan', digestIn(preview)); assert.equal(applied.status, 0, applied.stderr);
  const result = JSON.parse(applied.stdout);
  assert.equal(result.changed, 3, 'settings, policy manifest and stub');
  assert.ok(result.notes.some(n => /before 0\.2/.test(n)));
  assert.deepEqual(settings(root), {});
  assert.equal(JSON.parse(readFileSync(join(result.backups, 'journal.json'), 'utf8')).phase, 'complete');
  assert.deepEqual(readFileSync(receiptOf(result).changes.find(c => c.path === join(root, SETTINGS)).backup), wired);
  assert.match(run('--project', root, '--unwire').stdout, /nothing is wired/i);
});
test('v0.2 a failed --unwire apply rolls back, a change after the preview is refused, and malformed files are refused by name', t => {
  const root = tmp(t), sources = eidolon(t), files = [SETTINGS, POLICY, STUB_FILE];
  install({ project: root, sources, wireHooks: true, dryRun: false });
  const was = files.map(f => bytes(root, f)), plan = planInstall({ project: root, unwire: true });
  assert.deepEqual(plan.items.map(i => i.path), files.map(f => join(root, f)));
  const afterRename = ({ path, step }) => { if (step === 'install' && path.endsWith('policy-manifest.json')) throw Error('injected failure'); };
  assert.throws(() => applyPlan(plan, { dryRun: false, afterRename }), /injected failure/);
  assert.deepEqual(files.map(f => bytes(root, f)), was);
  assert.ok(!existsSync(join(root, '.eidolon/install.lock')));
  const journals = readdirSync(join(root, '.eidolon/backups')).map(id => JSON.parse(text(root, '.eidolon/backups/' + id + '/journal.json')));
  assert.ok(journals.some(j => j.phase === 'rolled-back'));
  const stale = planInstall({ project: root, unwire: true });
  writeFileSync(join(root, SETTINGS), J({ ...settings(root), added: true }));
  assert.throws(() => applyPlan(stale, { dryRun: false }), /changed/);
  for (const [file, body, re] of [[SETTINGS, '{not json', /settings\.json/], [SETTINGS, J({ hooks: { PreToolUse: [null] } }), /PreToolUse/], [SETTINGS, J({ permissions: { deny: 'x' } }), /permissions\.deny/], [POLICY, '[]', /policy-manifest\.json/]]) {
    const bad = tmp(t); put(bad, file, body);
    assert.throws(() => planInstall({ project: bad, unwire: true }), re, body);
    assert.equal(text(bad, file), body);
  }
});

test('v0.2 an identical installed skill is not a replacement: --guards after a default install needs no --replace', t => {
  const root = tmp(t), sources = eidolon(t);
  install({ project: root, sources, dryRun: false });
  const plan = planInstall({ project: root, sources, wireHooks: true });
  assert.ok(!plan.items.some(i => i.files), 'the identical skill folder is not in the plan');
  assert.ok(plan.notes.some(n => /\.claude\/skills\/eidolon is already installed and identical/.test(n)), 'the preview says so');
  const before = backupsOf(root), result = install({ project: root, sources, wireHooks: true, dryRun: false });
  assert.ok(result.changed > 0);
  assert.equal(settings(root).hooks.PreToolUse.length, 3, 'the pack is wired');
  const receipt = JSON.parse(readFileSync(join(result.backups, 'receipt.json')));
  assert.ok(!receipt.changes.some(c => c.path.endsWith('eidolon')), 'the skill folder was not backed up or rewritten');
  assert.ok(backupsOf(root).length >= before.length);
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
  assert.throws(() => install({ project: root, sources, wireHooks: true, dryRun: false }), /replace/);
  const result = install({ project: root, sources, wireHooks: true, replace: true, dryRun: false });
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

// ---- The unwire notes and the CLI edges (docs/fixes/FIX-2026-12-01-unwire-notes-and-cli-edges.md). Every name starts with "edges". ----
const PRE02 = /This install was wired before 0\.2/;
const escaped = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// The policy manifest as 0.1 wrote it (v0.1.0 to v0.1.3): the same keys as 0.2 and no denyBefore on the settings entry.
const manifest01 = ({ handlers, deny }) => ({ version: 1, owner: 'Eidolon', workType: 'standard', configurations: [{ path: SETTINGS, handlers, deny }], protectedPaths: ['.claude/skills/eidolon', POLICY, STUB_FILE] });
const writeManifest01 = root => writeFileSync(join(root, POLICY), J(manifest01(manifestAt(root).configurations[0]), null, 2) + '\n');

test('edges a: --unwire on an install wired before 0.2 notes that a rule you wrote cannot be told from an identical pack rule, removes every listed rule and points at the earlier backup', t => {
  const root = tmp(t), sources = eidolon(t), own = 'Edit(**/.claude/settings.local.json)', before = { permissions: { deny: [own, 'Read(./.env)'] } };
  put(root, SETTINGS, J(before));
  const wired = install({ project: root, sources, wireHooks: true, dryRun: false }), listed = manifestAt(root).configurations[0].deny;
  writeManifest01(root);
  assert.equal(manifestAt(root).configurations[0].denyBefore, undefined);
  assert.equal(evalManagedState({ cwd: root }), null, 'the wired guards accept the 0.1 manifest');
  const preview = install({ project: root, unwire: true }), note = preview.notes.find(n => PRE02.test(n));
  assert.ok(note, J(preview.notes));
  assert.match(note, /cannot tell a rule you wrote from an identical pack rule/);
  assert.match(note, /every deny rule the manifest lists goes/i);
  assert.match(note, /\.eidolon\/backups\//);
  assert.ok(!note.includes('\n'));
  assert.ok(!preview.notes.some(n => n.includes(own) && /stay/.test(n)), 'nothing records the rule as yours: ' + J(preview.notes));
  const diff = preview.previews.find(p => p.path === join(root, SETTINGS)).diff;
  for (const rule of listed) assert.match(diff, new RegExp('^-\\s+' + escaped(J(rule)) + ',?$', 'm'), 'the diff shows ' + rule + ' going');
  install({ project: root, unwire: true, dryRun: false });
  assert.deepEqual(settings(root), { permissions: { deny: ['Read(./.env)'] } }, 'every listed rule went, the identical one you wrote included');
  const earlier = receiptOf(wired).changes.find(c => c.path === join(root, SETTINGS));
  assert.deepEqual(readFileSync(earlier.backup), Buffer.from(J(before)), 'the backup of the earlier install holds the settings from before');
});
test('edges a: a 0.2 manifest always records denyBefore, even empty, so its --unwire prints no before-0.2 note', t => {
  for (const before of [null, { custom: 1 }, { permissions: { deny: ['Edit(**/.claude/settings.local.json)', 'Read(./.env)'] } }]) {
    const root = tmp(t), sources = eidolon(t), label = J(before);
    if (before) put(root, SETTINGS, J(before));
    install({ project: root, sources, wireHooks: true, dryRun: false });
    assert.deepEqual(manifestAt(root).configurations[0].denyBefore, before?.permissions ? ['Edit(**/.claude/settings.local.json)'] : [], label);
    const notes = install({ project: root, unwire: true }).notes;
    assert.ok(!notes.some(n => PRE02.test(n)), label + ' ' + J(notes));
    install({ project: root, unwire: true, dryRun: false });
    assert.deepEqual(settings(root), before ?? {}, label);
  }
});
test('edges a: --guards over an install wired before 0.2 keeps it marked, and a 0.1 manifest whose deny rules are gone prints no note', t => {
  const root = tmp(t), sources = eidolon(t);
  install({ project: root, sources, wireHooks: true, dryRun: false });
  writeManifest01(root);
  install({ project: root, sources, wireHooks: true, replace: true, dryRun: false });
  assert.equal(manifestAt(root).configurations[0].denyBefore, undefined, 'wiring again learns nothing about whose rules these are');
  assert.ok(install({ project: root, unwire: true }).notes.some(n => PRE02.test(n)), 'so the note still shows');
  const conf = settings(root); delete conf.permissions; writeFileSync(join(root, SETTINGS), J(conf, null, 2));
  const notes = install({ project: root, unwire: true }).notes;
  assert.ok(!notes.some(n => PRE02.test(n)), 'no deny rule goes, so there is nothing to note: ' + J(notes));
});
test('edges a: the CLI preview prints the before-0.2 note, and the --help line for --unwire names the exception', t => {
  const run = projectCli(t), root = tmp(t);
  assert.equal(run('--project', root, '--guards', '--yes', '--expect-plan', digestIn(run('--project', root, '--guards'))).status, 0);
  writeManifest01(root);
  const preview = run('--project', root, '--unwire'); assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /^NOTE: This install was wired before 0\.2\b.*identical pack rule.*\.eidolon\/backups\/.*$/m);
  const line = run('--help').stdout.split('\n').find(l => l.startsWith('--unwire'));
  assert.match(line, /your own deny rules[^.]*except that on an install wired before 0\.2 a rule of yours identical to a listed one goes too/);
});
test('edges b: the note on floor rules that stay says they were in the settings when the pack was last wired, which also holds after a lost manifest', t => {
  const root = tmp(t), sources = eidolon(t), own = 'Edit(**/.claude/settings.local.json)';
  put(root, SETTINGS, J({ permissions: { deny: [own] } }));
  const guards = () => install({ project: root, sources, wireHooks: true, replace: true, dryRun: false });
  guards();
  const first = install({ project: root, unwire: true }).notes.find(n => n.includes(own) && /stay/.test(n));
  rmSync(join(root, POLICY)); guards();
  const lost = install({ project: root, unwire: true }).notes.find(n => n.includes('Write(**/.eidolon/sessions/**)') && /stay/.test(n));
  for (const note of [first, lost]) {
    assert.ok(note, 'a note names the rules that stay');
    assert.match(note, /already in \.claude\/settings\.json when the guard pack was last wired, so they count as yours and stay/);
    assert.doesNotMatch(note, /before the guard pack was wired/);
  }
});
test('edges c: --unwire --yes with any --expect-plan digest, when nothing is wired, prints the nothing-is-wired message, writes nothing and exits 0', t => {
  const run = projectCli(t), bare = tmp(t), root = tmp(t);
  install({ project: root, sources: eidolon(t), dryRun: false });
  for (const dir of [bare, root]) {
    const was = fingerprint(dir);
    for (const digest of ['0'.repeat(64), 'X']) {
      const out = run('--project', dir, '--unwire', '--yes', '--expect-plan', digest), label = dir + ' ' + digest;
      assert.equal(out.status, 0, out.stderr); assert.equal(out.stderr, '', label);
      assert.match(out.stdout, /^EIDOLON UNWIRE: nothing is wired in .* that --unwire removes; nothing was written\.$/m, label);
      assert.equal(fingerprint(dir), was, label);
    }
    assert.equal(install({ project: dir, unwire: true, dryRun: false, expectedPlan: 'X' }).changed, 0);
  }
  assert.deepEqual(readdirSync(bare), []);
});
test('edges d: --unwire with --lock is refused before anything is written: it copies no files, so it takes no --lock', t => {
  const run = projectCli(t), root = tmp(t);
  for (const extra of [[], ['--yes'], ['--yes', '--expect-plan', '0'.repeat(64)]]) {
    const out = run('--project', root, '--unwire', '--lock', 'no-such-file', ...extra), label = extra.join(' ');
    assert.equal(out.status, 1, label); assert.equal(out.stdout, '', label);
    assert.match(out.stderr, /^EIDOLON INSTALL: --unwire needs --project and cannot be combined with --guards, --home, --replace or --lock\b.*copies no files, so it takes no --lock/, label);
  }
  // The refusal is the command line's: the API ignores a lock for an unwire, so a wrapper that always passes its vendor lock
  // (Hearth's prepareHearth does) can still unwire once it bundles this installer.
  assert.doesNotThrow(() => planInstall({ project: root, unwire: true, lock: 'no-such-file' }));
  assert.equal(planInstall({ project: root, unwire: true, lock: 'no-such-file' }).items.length, 0, 'nothing is wired, so nothing is planned');
  assert.deepEqual(readdirSync(root), []);
  assert.match(run('--help').stdout, /^--unwire .*Cannot be combined with --guards, --home, --replace or --lock\.$/m);
});
test('edges e: a --project or --home folder that does not exist is refused by name in the installer\'s own words, and nothing is written', t => {
  const run = projectCli(t), base = tmp(t), missing = join(base, 'no-such-folder');
  for (const args of [['--project', missing], ['--project', missing, '--guards'], ['--project', missing, '--unwire'], ['--project', missing, '--yes'], ['--home', missing]]) {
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
  for (const args of [['--project', file], ['--home', file], ['--project', file, '--unwire']]) {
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
test('edges g: an invalid work type is named, together with the two valid ones', t => {
  const run = projectCli(t), root = tmp(t);
  const out = run('--project', root, '--work-type', 'bogus');
  assert.equal(out.status, 1); assert.equal(out.stdout, '');
  assert.match(out.stderr, /^EIDOLON INSTALL: Invalid work type\b/);
  for (const word of ['"bogus"', 'standard', 'infrastructure']) assert.ok(out.stderr.includes(word), out.stderr);
  assert.throws(() => planInstall({ project: root, workType: 'Standard' }), e => ['"Standard"', 'standard', 'infrastructure'].every(w => e.message.includes(w)));
  assert.deepEqual(readdirSync(root), []);
});
