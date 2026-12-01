// The managed-state block of hooks/policy-manifest.mjs. A managed install is the hook files under
// <project>/.claude/skills/eidolon/hooks, where scripts/install.mjs places them; the fixture copies them there by hand,
// so these cases do not depend on the installer. Every case drives a wired entry point with hook JSON on stdin.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {cpSync, mkdtempSync, mkdirSync, rmSync, realpathSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {stable} from './policy-manifest.mjs';

const HOOKS = dirname(fileURLToPath(import.meta.url));
function managed(t) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'eidolon-managed-')));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const runtime = join(root, '.claude', 'skills', 'eidolon', 'hooks');
  cpSync(HOOKS, runtime, {recursive: true, filter: source => !source.endsWith('.test.mjs')});
  const put = (path, text) => { const file = join(root, path); mkdirSync(dirname(file), {recursive: true}); writeFileSync(file, text); };
  // The values are sentinels: a block message must never repeat what the configuration holds.
  put('.claude/settings.json', JSON.stringify({theme: 'SENTINEL-THEME', permissions: {deny: ['Bash(SENTINEL-RULE *)']}}));
  return {root, runtime, put};
}
const run = (root, runtime, script, event) => spawnSync(process.execPath, [join(runtime, script), '--project', root], {
  cwd: root, encoding: 'utf8', timeout: 20000, input: JSON.stringify({cwd: root, session_id: 's1', ...event}),
});
const EVENTS = [
  ['guard-bash.mjs', {tool_name: 'Bash', tool_input: {command: 'echo hello'}}],
  ['guard-bash.mjs', {tool_name: 'PowerShell', tool_input: {command: 'Write-Output hello'}}],
  ['guard-write.mjs', {tool_name: 'Write', tool_input: {file_path: 'src/a.js', content: 'export {};'}}],
  ['guard-dispatch.mjs', {tool_name: 'Agent', tool_input: {subagent_type: 'Explore', model: 'sonnet', prompt: 'look'}}],
];
const blockedByPolicy = (r, what) => {
  assert.equal(r.status, 2, `${what}: expected block, got exit ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
  assert.match(r.stderr, /^MANAGED POLICY \[BLOCKED/, what);
  assert.equal(r.stdout, '', what);
  assert.ok(!/SENTINEL/.test(r.stderr), `${what}: configuration contents in the message: ${r.stderr}`);
};

test('P1 a managed install with no policy manifest keeps blocking, and the message names the recovery a person runs', t => {
  const {root, runtime} = managed(t);
  for (const [script, event] of EVENTS) {
    const what = script + ' ' + event.tool_name, r = run(root, runtime, script, event);
    blockedByPolicy(r, what);
    assert.ok(r.stderr.includes('node .claude/skills/eidolon/scripts/install.mjs --project . --guards'), `${what}: the command that wires it again is missing: ${r.stderr}`);
    assert.ok(r.stderr.includes('--unwire'), `${what}: the flag that removes the wiring is missing: ${r.stderr}`);
    // A managed install always holds the skill already, and the installer refuses to write over it without this flag.
    assert.ok(r.stderr.includes('--replace'), `${what}: the flag the installer asks for when the skill is already there is missing: ${r.stderr}`);
    assert.match(r.stderr, /\bperson\b.*\bterminal\b/i, what + ': the message says who runs it and where');
  }
});

test('edges b: the no-manifest recovery says that wiring again counts the deny rules already there as the person\'s own, and that --unwire without a manifest leaves deny rules alone', t => {
  const {root, runtime} = managed(t);
  for (const [script, event] of EVENTS) {
    const what = script + ' ' + event.tool_name, r = run(root, runtime, script, event);
    blockedByPolicy(r, what);
    assert.ok(r.stderr.includes('node .claude/skills/eidolon/scripts/install.mjs --project . --guards'), `${what}: ${r.stderr}`);
    assert.match(r.stderr, /--guards counts the deny rules already in \.claude\/settings\.json as the person's own, so a later --unwire leaves them/, what);
    assert.match(r.stderr, /--unwire without a policy manifest removes the hook handlers and leaves the deny rules alone/, what);
  }
});

test('P2 a manifest whose wiring is gone keeps the plain block: the recovery commands belong to the no-manifest case', t => {
  const {root, runtime, put} = managed(t);
  const handler = stable({event: 'PreToolUse', matcher: 'Bash', handler: {type: 'command', command: 'node', args: ['guard.mjs']}});
  put('.eidolon/policy-manifest.json', JSON.stringify({version: 1, owner: 'Eidolon', workType: 'standard',
    configurations: [{path: '.claude/settings.json', handlers: [handler], deny: []}], protectedPaths: ['.claude/skills/eidolon']}));
  for (const [script, event] of EVENTS) {
    const what = script + ' ' + event.tool_name, r = run(root, runtime, script, event);
    blockedByPolicy(r, what);
    assert.match(r.stderr, /missing, changed or invalid/, what);
    assert.ok(!r.stderr.includes('--guards') && !r.stderr.includes('--unwire'), `${what}: ${r.stderr}`);
  }
});

test('P3 denyBefore must be a list of deny rules of the same entry; anything else makes the manifest invalid', async () => {
  const {manifestAt} = await import('./policy-manifest.mjs');
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'eidolon-deny-before-')));
  try {
    const handler = stable({event: 'PreToolUse', matcher: 'Bash', handler: {type: 'command', command: 'node', args: ['guard.mjs']}});
    const write = denyBefore => {
      mkdirSync(join(root, '.eidolon'), {recursive: true});
      writeFileSync(join(root, '.eidolon', 'policy-manifest.json'), JSON.stringify({version: 1, owner: 'Eidolon', workType: 'standard',
        configurations: [{path: '.claude/settings.json', handlers: [handler], deny: ['Bash(git push --force *)', 'Edit(**/x)'], ...(denyBefore === undefined ? {} : {denyBefore})}],
        protectedPaths: ['.claude/skills/eidolon']}));
    };
    for (const ok of [undefined, [], ['Bash(git push --force *)']]) {
      write(ok);
      assert.doesNotThrow(() => manifestAt(root), 'denyBefore ' + JSON.stringify(ok));
    }
    for (const bad of ['Bash(git push --force *)', [7], ['Bash(rm -rf *)'], {}, null]) {
      write(bad);
      assert.throws(() => manifestAt(root), /Invalid managed configuration/, 'denyBefore ' + JSON.stringify(bad));
    }
  } finally { rmSync(root, {recursive: true, force: true}); }
});
