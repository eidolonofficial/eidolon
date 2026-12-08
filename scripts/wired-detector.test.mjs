// scripts/wired-detector.test.mjs
//
// 0.3 retires the guard pack, and an install must never remove a hook file that a project's settings still run:
// the pack wrote its entries with onFailure: block, so a missing file blocks every call the entry matches.
// These tests hold the detector (wiredState), the refusal text (wiredRefusal) and assertNotWired in scripts/install.mjs.
//
// Fixtures live in scripts/fixtures/wired/ under flat names, because the installer drops any path segment named
// .claude or .eidolon when it copies the skill. Each file is what a real installer wrote into a temp project on
// 2026-12-07, with the tag exported by git archive, a preview first and then --yes --expect-plan DIGEST:
//   v0.1.0-*.json           v0.1.0: node scripts/install.mjs --project P            (wired by default, no onFailure)
//   v0.1.3-*.json           v0.1.3: node scripts/install.mjs --project P            (wired by default, onFailure block)
//   v0.2.0-guards-*.json    v0.2.0: node scripts/install.mjs --project P --guards
//   v0.2.0-unwired-*.json   that v0.2.0 project after its own installed copy ran --unwire
//   v0.1.3-unwired-*.json   that v0.1.3 project after the v0.2.0 installer ran --unwire
// v0.1.1 and v0.1.2 wire exactly as v0.1.3 does (their installers differ from it by two lines).

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { assertNotWired, wiredRefusal, wiredState } from './install.mjs';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'wired');
const fixture = name => readFileSync(join(FIXTURES, name), 'utf8');
const SETTINGS = '.claude/settings.json', LOCAL = '.claude/settings.local.json', MANIFEST = '.eidolon/policy-manifest.json';
const PACK = ['guard-bash.mjs', 'guard-write.mjs', 'guard-dispatch.mjs', 'post-tool-entry.mjs', 'subagent-start.mjs', 'subagent-stop.mjs'];
// What a 0.3 bundle ships under hooks/: the template hooks, and none of the six pack files.
const SHIPPED = new Set(['hooks/starter-guard.mjs', 'hooks/session-save.mjs', 'hooks/session-restore.mjs', 'hooks/seat-surface.mjs',
  'hooks/codebase-memory-orient.mjs', 'hooks/graphify-orient.mjs', 'hooks/mempalace-orient.mjs', 'hooks/trusted-exe.mjs', 'hooks/confined-path.mjs']);

// A temp project that holds the given files, keyed by project-relative path.
function project(t, files = {}) {
  const root = mkdtempSync(join(tmpdir(), 'eidolon-wired-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [rel, text] of Object.entries(files)) { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), text); }
  return root;
}
const listing = root => readdirSync(root, { recursive: true }).map(String).sort().join('\n');
const settingsWith = handler => JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [handler] }] } });
const hooksOf = state => state.handlers.map(h => h.hook).sort();

for (const [tag, settings, manifest, matcher] of [
  ['v0.1.0, which wrote no onFailure', 'v0.1.0-settings.json', 'v0.1.0-manifest.json', 'Write|Edit'],
  ['v0.1.3, wired by default', 'v0.1.3-settings.json', 'v0.1.3-manifest.json', 'Write|Edit'],
  ['v0.2.0 with --guards', 'v0.2.0-guards-settings.json', 'v0.2.0-guards-manifest.json', 'Write|Edit|MultiEdit|NotebookEdit'],
]) {
  test('a project wired by ' + tag + ' is detected: six handlers and a listed manifest', t => {
    const root = project(t, { [SETTINGS]: fixture(settings), [MANIFEST]: fixture(manifest) });
    for (const shipped of [null, SHIPPED]) {
      const state = wiredState(root, shipped);
      assert.equal(state.wired, true);
      assert.deepEqual(hooksOf(state), [...PACK].sort());
      assert.ok(state.handlers.every(h => h.file === SETTINGS && h.retired === true));
      assert.equal(state.handlers.find(h => h.hook === 'guard-write.mjs').matcher, matcher);
      assert.equal(state.manifest, true);
      assert.deepEqual(state.unreadable, []);
    }
    assert.throws(() => assertNotWired(root, SHIPPED), /still wired to Eidolon hook files/);
  });
}

test('a project that the real 0.2.0 unwire has cleaned is not wired, whichever version wired it', t => {
  for (const [settings, manifest] of [['v0.2.0-unwired-settings.json', 'v0.2.0-unwired-manifest.json'], ['v0.1.3-unwired-settings.json', 'v0.1.3-unwired-manifest.json']]) {
    const root = project(t, { [SETTINGS]: fixture(settings), [MANIFEST]: fixture(manifest), '.claude/eidolon-manifest.yaml': 'version: 1\n' });
    assert.deepEqual(wiredState(root, SHIPPED), { wired: false, handlers: [], unreadable: [], manifest: false });
    assert.doesNotThrow(() => assertNotWired(root, SHIPPED));
  }
});

test('a project with no settings, or with no .claude folder at all, is not wired', t => {
  assert.equal(wiredState(project(t), SHIPPED).wired, false);
  assert.equal(wiredState(project(t, { 'README.md': 'x\n' }), null).wired, false);
  assert.equal(wiredState(project(t, { [SETTINGS]: '{"permissions":{"deny":["Bash(git push --force *)"]}}' }), SHIPPED).wired, false);
});

test('a pack entry that sits only in settings.local.json is detected, and the text names that file', t => {
  const wired = JSON.parse(fixture('v0.2.0-guards-settings.json'));
  const root = project(t, { [SETTINGS]: '{}', [LOCAL]: JSON.stringify({ hooks: wired.hooks }), [MANIFEST]: fixture('v0.2.0-unwired-manifest.json') });
  const state = wiredState(root, SHIPPED);
  assert.equal(state.wired, true);
  assert.equal(state.manifest, false);
  assert.ok(state.handlers.length === 6 && state.handlers.every(h => h.file === LOCAL));
  const text = wiredRefusal(state);
  assert.match(text, /\.claude\/settings\.local\.json: PreToolUse \[Bash\|PowerShell\] runs guard-bash\.mjs/);
  assert.match(text, /Remove the entries in \.claude\/settings\.local\.json by hand/);
});

test('hand-written spellings of a pack hook are detected: a command string, backslashes, a relative path, another case', t => {
  for (const handler of [
    { type: 'command', command: 'node "$CLAUDE_PROJECT_DIR/.claude/skills/eidolon/hooks/guard-bash.mjs" --project "$CLAUDE_PROJECT_DIR"' },
    { type: 'command', command: 'node', args: ['.claude\\skills\\eidolon\\hooks\\guard-write.mjs'] },
    { type: 'command', command: 'node .claude/skills/eidolon/hooks/subagent-stop.mjs' },
    { type: 'command', command: 'node', args: ['C:/My Projects/app/.claude/skills/eidolon/hooks/../hooks/guard-dispatch.mjs'] },
    { type: 'command', command: 'node', args: ['${CLAUDE_PROJECT_DIR}/.claude/skills/eidolon/hooks/Guard-Bash.mjs'] },
    { type: 'command', command: 'node', args: ['${CLAUDE_PROJECT_DIR}/.claude/skills/eidolon/hooks/sub/../guard-bash.mjs'] },
  ]) {
    const state = wiredState(project(t, { [SETTINGS]: settingsWith(handler) }), null);
    assert.equal(state.wired, true, JSON.stringify(handler));
    assert.equal(state.handlers.length, 1);
    assert.equal(state.handlers[0].retired, true);
  }
});

test('a hook that only resembles a pack hook is not detected', t => {
  for (const handler of [
    { type: 'command', command: 'node', args: ['${CLAUDE_PROJECT_DIR}/.claude/hooks/guard-bash.mjs'] },
    { type: 'command', command: 'node', args: ['${CLAUDE_PROJECT_DIR}/tools/guard-write.mjs'] },
    { type: 'command', command: 'ls .claude/skills/eidolon/hooks/' },
    { type: 'command', command: 'node', args: ['${CLAUDE_PROJECT_DIR}/.claude/skills/other/hooks/guard-bash.mjs'] },
    { type: 'command', command: 'node', args: ['${CLAUDE_PROJECT_DIR}/.claude/skills/eidolon/hooks/nested/guard-bash.mjs'] },
    // A path that climbs out of the hooks folder names another file (the old installer's F23 case).
    { type: 'command', command: 'node', args: ['${CLAUDE_PROJECT_DIR}/.claude/skills/eidolon/hooks/../../evil/guard-bash.mjs'] },
    { type: 'command', command: 'node "${CLAUDE_PROJECT_DIR}/.claude/skills/eidolon/hooks/../x/post-tool-entry.mjs"' },
    { type: 'command', command: 'echo guard-bash.mjs' },
  ]) {
    assert.equal(wiredState(project(t, { [SETTINGS]: settingsWith(handler) }), null).wired, false, JSON.stringify(handler));
  }
});

test('a template hook under the skill counts only when the bundle does not ship its file', t => {
  const entry = name => settingsWith({ type: 'command', command: 'node', args: ['${CLAUDE_PROJECT_DIR}/.claude/skills/eidolon/hooks/' + name] });
  const kept = project(t, { [SETTINGS]: entry('session-save.mjs') });
  assert.equal(wiredState(kept, SHIPPED).wired, false);
  assert.equal(wiredState(kept, null).wired, false);
  const gone = project(t, { [SETTINGS]: entry('orient-gate.mjs') });
  assert.equal(wiredState(gone, null).wired, false);
  const state = wiredState(gone, SHIPPED);
  assert.equal(state.wired, true);
  assert.deepEqual(state.handlers.map(h => [h.hook, h.retired]), [['orient-gate.mjs', false]]);
  assert.match(wiredRefusal(state), /Not guard pack files, so the unwire leaves their entries: orient-gate\.mjs\. Remove those entries by hand/);
  // A Map of the bundle's files, as planInstall holds it, works where a Set does.
  assert.equal(wiredState(gone, new Map([['hooks/orient-gate.mjs', {}]])).wired, false);
});

test('a policy manifest that still lists a configuration counts, even with no hook left in the settings', t => {
  const root = project(t, { [SETTINGS]: '{}', [MANIFEST]: fixture('v0.2.0-guards-manifest.json') });
  const state = wiredState(root, SHIPPED);
  assert.deepEqual([state.wired, state.handlers.length, state.manifest], [true, 0, true]);
  assert.match(wiredRefusal(state), /\.eidolon\/policy-manifest\.json still lists the guard pack wiring/);
  assert.equal(wiredState(project(t, { [MANIFEST]: 'not json' }), SHIPPED).wired, false);
  assert.equal(wiredState(project(t, { [MANIFEST]: '{"configurations":"x"}' }), SHIPPED).wired, false);
});

test('a settings file that is not valid JSON counts only when its text names the hooks folder', t => {
  const broken = '{ "hooks": { "PreToolUse": [ { "hooks": [ { "command": "node", "args": ["${CLAUDE_PROJECT_DIR}/.claude/skills/eidolon/hooks/guard-bash.mjs"], } ] } ] } }';
  const state = wiredState(project(t, { [SETTINGS]: broken }), SHIPPED);
  assert.deepEqual([state.wired, state.unreadable], [true, [SETTINGS]]);
  assert.match(wiredRefusal(state), /\.claude\/settings\.json is not valid JSON and names the Eidolon hooks folder/);
  assert.match(wiredRefusal(state), /Repair the file that is not valid JSON/);
  const escaped = '{ "hooks": "C:\\\\app\\\\.claude\\\\skills\\\\eidolon\\\\hooks\\\\guard-bash.mjs", }';
  assert.equal(wiredState(project(t, { [LOCAL]: escaped }), SHIPPED).wired, true);
  assert.equal(wiredState(project(t, { [SETTINGS]: '{ "model": "sonnet", }' }), SHIPPED).wired, false);
});

test('odd shapes in a settings file are read without an error and do not count', t => {
  for (const hooks of [[], 'x', null, 7, { PreToolUse: 'x' }, { PreToolUse: [null, 'x', {}, { hooks: 'x' }, { hooks: [null, 7, {}, { command: 7, args: 'x' }, { args: [null, 7] }] }] }]) {
    assert.equal(wiredState(project(t, { [SETTINGS]: JSON.stringify({ hooks }) }), SHIPPED).wired, false, JSON.stringify(hooks));
  }
  assert.equal(wiredState(project(t, { [SETTINGS]: '[]' }), SHIPPED).wired, false);
});

test('the refusal says what was found, why it matters and the commands that take the wiring out', t => {
  const root = project(t, { [SETTINGS]: fixture('v0.1.3-settings.json'), [MANIFEST]: fixture('v0.1.3-manifest.json') });
  const text = wiredRefusal(wiredState(root, SHIPPED));
  for (const hook of PACK) assert.ok(text.includes(' runs ' + hook), hook);
  assert.match(text, /\.claude\/settings\.json: SubagentStop \[every call\] runs subagent-stop\.mjs/);
  assert.match(text, /nothing was installed/);
  assert.match(text, /"onFailure": "block" then blocks every shell, write and agent call/);
  assert.ok(text.includes('node .claude/skills/eidolon/scripts/install.mjs --project . --unwire'));
  assert.ok(text.includes("$env:EIDOLON_UPDATE_CHECK = '0'; npx -y eidolon-hearth@0.2.0 . --unwire"));
  assert.ok(text.includes('EIDOLON_UPDATE_CHECK=0 npx -y eidolon-hearth@0.2.0 . --unwire'));
  assert.ok(text.includes('docs/migrating-from-the-guard-pack.md'));
  assert.ok(!text.includes('settings.local.json'), 'the by-hand line appears only when the local file holds an entry');
  assert.ok(!/[^\x20-\x7e\n]/.test(text), 'plain ASCII, no control character');
  // How the unwire is applied, and the way out when it cannot help: an entry it does not know, or a home folder.
  assert.match(text, /^Each shows its plan before it writes: the node line prints the line to run next \(--yes --expect-plan DIGEST\), and the npx lines ask you to type yes\.$/m);
  assert.match(text, /^If the unwire finds nothing to change, or refuses the folder because it is your home folder, remove the entries listed above by hand\.$/m);
  assert.ok(text.indexOf('remove the entries listed above by hand') < text.indexOf('Then run this install again'), 'the way out comes before the retry');
  assert.match(text, /^This project is still wired to Eidolon hook files/);
  const home = wiredRefusal(wiredState(root, SHIPPED), { home: true });
  assert.match(home, /^This folder is still wired to Eidolon hook files/);
  // A folder given to --home is not a project: neither line that names the place calls it one.
  assert.match(text, / From a terminal at the project root:$/m);
  assert.match(home, / From a terminal in that folder:$/m);
  assert.ok(!home.includes('project root'), 'the refusal under --home names no project root');
  const lines = text.split('\n');
  assert.equal(home.split('\n').filter((line, i) => line !== lines[i]).length, 2, 'only the two lines that name the place differ under --home');
});

// The refusal and the migration note give the same commands. Nothing else reads the note, so without this a change to
// one of them (the pinned version, a flag) would leave the other telling people something that no longer works.
test('the migration note holds every command line the refusal prints', t => {
  const note = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'migrating-from-the-guard-pack.md'), 'utf8');
  const root = project(t, { [SETTINGS]: fixture('v0.2.0-guards-settings.json'), [MANIFEST]: fixture('v0.2.0-guards-manifest.json') });
  const commands = wiredRefusal(wiredState(root, SHIPPED)).split('\n').flatMap(line => /^  [^:]+:\s+(\S.* --unwire)$/.exec(line)?.[1] ?? []);
  assert.equal(commands.length, 3, 'the node line, the PowerShell line and the bash line');
  for (const command of commands) assert.ok(note.includes(command), 'the note lacks: ' + command);
  assert.ok(commands.every(c => /install\.mjs --project \. --unwire$|eidolon-hearth@0\.2\.0 \. --unwire$/.test(c)), 'each is the 0.2.0 unwire');
});

test('names taken from the project are cut short and cannot send a control sequence to the terminal', t => {
  const esc = String.fromCharCode(27), long = 'x'.repeat(500);
  const settings = JSON.stringify({ hooks: { ['Pre' + esc + '[2J']: [{ matcher: long, hooks: [{ command: 'node', args: ['.claude/skills/eidolon/hooks/guard-bash.mjs'] }] }] } });
  const text = wiredRefusal(wiredState(project(t, { [SETTINGS]: settings }), SHIPPED));
  assert.ok(!text.includes(esc));
  assert.ok(!text.includes('x'.repeat(81)));
  const many = { hooks: { PreToolUse: Array.from({ length: 30 }, (_, i) => ({ matcher: 'm' + i, hooks: [{ command: 'node', args: ['.claude/skills/eidolon/hooks/guard-bash.mjs'] }] })) } };
  assert.match(wiredRefusal(wiredState(project(t, { [SETTINGS]: JSON.stringify(many) }), SHIPPED)), /\n  and 18 more\n/);
});

test('detecting and refusing write nothing to the project', t => {
  const root = project(t, { [SETTINGS]: fixture('v0.2.0-guards-settings.json'), [MANIFEST]: fixture('v0.2.0-guards-manifest.json') });
  const before = listing(root), settings = readFileSync(join(root, SETTINGS), 'utf8');
  assert.throws(() => assertNotWired(root, SHIPPED));
  assert.equal(listing(root), before);
  assert.equal(readFileSync(join(root, SETTINGS), 'utf8'), settings);
});
