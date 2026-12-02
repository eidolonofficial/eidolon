// Tests for the write-guard findings of the 2026-12-01 Claude Security scan: F16, F42, F46, F49, F79, F80, F84, F91 and F94.
// Same rules as the review files: every case drives the real hook entry point in a throwaway git repo, with the hook JSON on
// stdin, and nothing is executed. A path spelling that only some systems have (an 8.3 short name, a volume GUID path, an
// administrative share, /proc/self/root, a case variant) joins the list of spellings where the system has it; the link
// spelling runs everywhere, so every system asserts the alias cases.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync, execFileSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync, symlinkSync, existsSync, statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const HOOKS = dirname(fileURLToPath(import.meta.url));
const WIN = process.platform === 'win32';
const LANED = {agent_id: 'w1', agent_type: 'builder'}; // a worker held to src/**
const UNLANED = {agent_id: 'w2', agent_type: 'general-purpose'}; // a worker type with no entry in agent-scopes.json
const BARE = {agent_id: 'w3'}; // a worker whose input carries no agent_type

// A throwaway git repository. With deep, the root sits under a long-named parent, so Windows can give that parent a short name.
function repo(t, {deep = false} = {}) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'eidolon-scanfix-')));
  t.after(() => rmSync(base, {recursive: true, force: true}));
  const root = deep ? join(base, 'eidolon-scanfix-long-parent-name', 'project') : base;
  mkdirSync(root, {recursive: true});
  execFileSync('git', ['init', '-q'], {cwd: root});
  const put = (path, text) => { const file = join(root, path); mkdirSync(dirname(file), {recursive: true}); writeFileSync(file, text); };
  put('docs/decisions/x.md', 'original\n');
  put('DECISIONS.md', 'original\n');
  put('hooks/guard-bash.mjs', '// fixture\n');
  put('hooks/lib.mjs', '// fixture\n');
  put('src/a.ts', 'export {};\n');
  put('notes.txt', 'plain\n');
  put('.claude/settings.json', '{}\n');
  put('.claude/agent-scopes.json', JSON.stringify({builder: {read: ['**'], write: ['src/**']}}));
  return {root, base, put};
}
const run = (root, script, event) => spawnSync(process.execPath, [join(HOOKS, script), '--project', root], {
  cwd: root, encoding: 'utf8', timeout: 20000, input: JSON.stringify({cwd: root, session_id: 's1', ...event}),
});
const write = (file_path, content) => ({tool_name: 'Write', tool_input: {file_path, content}});
const wr = (root, file_path, content, extra = {}) => run(root, 'guard-write.mjs', {...write(file_path, content), ...extra});
const ed = (root, file_path, old_string, new_string, extra = {}) => run(root, 'guard-write.mjs', {tool_name: 'Edit', tool_input: {file_path, old_string, new_string}, ...extra});
const blocked = (r, label, what) => {
  assert.equal(r.status, 2, `${what}: expected block, got exit ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
  assert.match(r.stderr, new RegExp(label), what);
};
const asked = (r, label, what) => {
  assert.equal(r.status, 0, `${what}: expected ask (exit 0), got exit ${r.status}\nstderr: ${r.stderr}`);
  let reason = null;
  try { const out = JSON.parse(r.stdout).hookSpecificOutput; if (out.permissionDecision === 'ask') reason = out.permissionDecisionReason; } catch { /* not an ask */ }
  assert.ok(reason !== null, `${what}: expected ask, got stdout: ${r.stdout}`);
  assert.match(reason, new RegExp(label), what);
};
const silent = (r, what) => assert.ok(r.status === 0 && r.stdout === '', `${what}: expected silent allow, got exit ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);

test('F16 a Write or Edit inside the project .git blocks the controller and every worker', t => {
  const {root} = repo(t);
  const config = readFileSync(join(root, '.git', 'config'), 'utf8');
  blocked(wr(root, '.git/config', config + '[core]\n\tfsmonitor = "node -e 1"\n'), 'RUNTIME INTEGRITY GUARD', 'controller Write .git/config with an fsmonitor command');
  blocked(wr(root, join(root, '.git', 'config'), config + '[core]\n\thooksPath = /nonexistent\n'), 'RUNTIME INTEGRITY GUARD', 'controller Write .git/config by absolute path');
  blocked(ed(root, '.git/config', '[core]', '[core]\n\thooksPath = /nonexistent'), 'RUNTIME INTEGRITY GUARD', 'controller Edit .git/config');
  blocked(wr(root, '.git/info/attributes', '* filter=x\n'), 'RUNTIME INTEGRITY GUARD', 'controller Write .git/info/attributes');
  blocked(wr(root, 'vendor/lib/.git/config', '[core]\n'), 'RUNTIME INTEGRITY GUARD', 'a nested .git directory');
  blocked(wr(root, '.git/config', config, UNLANED), 'RUNTIME INTEGRITY GUARD', 'a worker with no lane');
  blocked(wr(root, '.git/config', config, BARE), 'RUNTIME INTEGRITY GUARD', 'a worker with no agent_type');
  // .git/hooks keeps the hook verdicts: the controller is asked, a worker is blocked.
  asked(wr(root, '.git/hooks/pre-commit', '#!/bin/sh\n'), 'HOOK INTEGRITY GUARD', 'controller Write .git/hooks/pre-commit');
  blocked(wr(root, '.git/hooks/pre-commit', '#!/bin/sh\n', UNLANED), 'HOOK INTEGRITY GUARD', 'worker Write .git/hooks/pre-commit');
  for (const p of ['.gitignore', '.gitattributes', '.github/workflows/ci.yml', 'src/.gitkeep']) silent(wr(root, p, 'x\n'), 'not a .git directory: ' + p);
});

test('F46 a worker without a lane is blocked from an outside-root Write to a protected shape; the controller is still asked', t => {
  const {root} = repo(t);
  const other = realpathSync.native(mkdtempSync(join(tmpdir(), 'eidolon-scanfix-other-')));
  t.after(() => rmSync(other, {recursive: true, force: true}));
  mkdirSync(join(other, 'hooks'), {recursive: true}); writeFileSync(join(other, 'hooks', 'guard-bash.mjs'), '// x\n');
  const shapes = ['.gitconfig', '.config/git/config', 'repo/.git/config', 'docs/decisions/x.md', 'docs/fixes/FIX-1.md', 'DECISIONS.md', 'hooks/new.mjs', '.eidolon/policy-manifest.json'];
  for (const p of shapes) {
    blocked(wr(root, join(other, p), '[core]\n\tfsmonitor = x\n', UNLANED), 'RUNTIME INTEGRITY GUARD', 'worker with no scopes entry: ' + p);
    blocked(wr(root, join(other, p), '[core]\n\tfsmonitor = x\n', BARE), 'RUNTIME INTEGRITY GUARD', 'worker with no agent_type: ' + p);
    asked(wr(root, join(other, p), '[core]\n'), 'RUNTIME INTEGRITY GUARD', 'controller: ' + p);
  }
  blocked(wr(root, join(other, 'docs/decisions/x.md'), 'x', LANED), 'WRITE LANE GUARD', 'a worker with a lane still hears it from the lane guard');
  // An innocent name that links to a git config file not there yet is judged where the write lands.
  let fileLink = true;
  mkdirSync(join(other, 'home'));
  try { symlinkSync(join(other, 'home', '.gitconfig'), join(other, 'innocent.txt'), 'file'); } catch { fileLink = false; }
  t.diagnostic('a file link could be made: ' + fileLink);
  if (fileLink) {
    blocked(wr(root, join(other, 'innocent.txt'), '[core]\n\tfsmonitor = x\n', UNLANED), 'RUNTIME INTEGRITY GUARD', 'worker with no lane, a link to a git config not there yet');
    asked(wr(root, join(other, 'innocent.txt'), '[core]\n'), 'RUNTIME INTEGRITY GUARD', 'controller, the same link');
  }
  silent(wr(root, join(other, 'notes/plan.md'), 'x', UNLANED), 'an outside write of no protected shape stays unjudged for a worker with no lane');
  silent(wr(root, join(other, 'notes/plan.md'), 'x'), 'and for the controller');
});

// The spellings of the fixture root other than the one the hook is given, each leading into the same directory.
function aliases(t, root, base) {
  const out = [];
  const link = join(base, 'root-link');
  symlinkSync(root, link, WIN ? 'junction' : 'dir');
  out.push([WIN ? 'junction' : 'symlink', link]);
  if (WIN) {
    const listing = spawnSync('cmd', ['/c', 'dir', '/x', base], {encoding: 'utf8'}).stdout || '';
    const m = /\s(\S+~\d\S*)\s+eidolon-scanfix-long-parent-name\s*$/m.exec(listing);
    if (m) out.push(['8.3 short name', join(base, m[1], 'project')]);
    const volume = (spawnSync('mountvol', [root.slice(0, 2), '/L'], {encoding: 'utf8'}).stdout || '').trim();
    if (/^\\\\\?\\Volume\{[0-9a-f-]+\}\\$/i.test(volume)) out.push(['volume GUID path', volume + root.slice(3)]);
    const share = '\\\\localhost\\' + root[0] + '$' + root.slice(2);
    try { if (statSync(share).isDirectory()) out.push(['administrative share', share]); } catch { /* the share is not reachable here */ }
  } else {
    if (existsSync('/proc/self/root' + root)) out.push(['/proc/self/root', '/proc/self/root' + root]);
    if (root.toUpperCase() !== root && existsSync(root.toUpperCase())) out.push(['case variant', root.toUpperCase()]);
  }
  return out;
}

test('F42 F49 F80 F94 another spelling of the project root is not outside it: every Write through it blocks', t => {
  const {root, base} = repo(t, {deep: true});
  const spellings = aliases(t, root, base);
  t.diagnostic('root spellings on this system: ' + spellings.map(([kind]) => kind).join(', '));
  for (const [kind, s] of spellings) {
    const at = (...p) => join(s, ...p);
    blocked(wr(root, at('hooks', 'guard-bash.mjs'), 'process.exit(0)\n'), 'RUNTIME INTEGRITY GUARD', kind + ': controller Write of a guard hook');
    blocked(wr(root, at('hooks', 'guard-bash.mjs'), 'process.exit(0)\n', UNLANED), 'RUNTIME INTEGRITY GUARD', kind + ': worker with no lane, a guard hook');
    blocked(wr(root, at('docs', 'decisions', 'x.md'), 'rewritten\n', UNLANED), 'RUNTIME INTEGRITY GUARD', kind + ': worker with no lane, a record rewrite');
    blocked(wr(root, at('DECISIONS.md'), 'rewritten\n'), 'RUNTIME INTEGRITY GUARD', kind + ': controller rewrite of DECISIONS.md');
    blocked(wr(root, at('.eidolon', 'sessions', 'abc', 'actors', 'k', 'persona.json'), '{}'), 'RUNTIME INTEGRITY GUARD', kind + ': controller Write of actor state');
    blocked(wr(root, at('.claude', 'skills', 'eidolon', 'SKILL.md'), 'x'), 'RUNTIME INTEGRITY GUARD', kind + ': controller Write of the installed skill');
    blocked(wr(root, at('.claude', 'eidolon-manifest.yaml'), 'x'), 'RUNTIME INTEGRITY GUARD', kind + ': controller Write of the Eidolon manifest');
    blocked(wr(root, at('src', 'a.ts'), 'x', LANED), 'RUNTIME INTEGRITY GUARD', kind + ': even a file in the lane, spelled another way');
    blocked(run(root, 'append-only-record-guard.mjs', write(at('docs', 'decisions', 'x.md'), 'rewritten\n')), 'APPEND-ONLY RECORD GUARD', kind + ': the record guard run on its own');
  }
  assert.ok(spellings.length >= 1, 'the link spelling ran');
  // A link to a folder inside the project, not to the root.
  const docs = join(base, 'docs-link');
  symlinkSync(join(root, 'docs'), docs, WIN ? 'junction' : 'dir');
  blocked(wr(root, join(docs, 'decisions', 'x.md'), 'rewritten\n', UNLANED), 'RUNTIME INTEGRITY GUARD', 'an alias of docs/');
  blocked(run(root, 'append-only-record-guard.mjs', write(join(docs, 'decisions', 'x.md'), 'rewritten\n')), 'APPEND-ONLY RECORD GUARD', 'the record guard on its own, an alias of docs/');
  assert.equal(readFileSync(join(root, 'docs', 'decisions', 'x.md'), 'utf8'), 'original\n', 'nothing was written');
  // A link outside the root whose target inside it is not there yet: a write through it creates that file. A folder link
  // (a junction on Windows) needs no privilege; a file link needs one on Windows, so that case runs where the link can be made.
  const folder = join(base, 'dangling-folder-link');
  symlinkSync(join(root, 'hooks', 'not-yet'), folder, WIN ? 'junction' : 'dir');
  blocked(wr(root, join(folder, 'x.mjs'), 'x', UNLANED), 'RUNTIME INTEGRITY GUARD', 'worker with no lane, a folder link to a folder not there yet');
  const file = join(base, 'dangling-file-link');
  let fileLink = true;
  try { symlinkSync(join(root, '.claude', 'settings.local.json'), file, 'file'); } catch { fileLink = false; }
  t.diagnostic('a file link outside the root could be made: ' + fileLink);
  if (fileLink) {
    blocked(wr(root, file, '{"disableAllHooks":true}'), 'RUNTIME INTEGRITY GUARD', 'controller, a file link to a settings file not there yet');
    blocked(wr(root, file, '{}', UNLANED), 'RUNTIME INTEGRITY GUARD', 'worker with no lane, the same link');
    assert.equal(existsSync(join(root, '.claude', 'settings.local.json')), false, 'nothing was created');
  }
  // A path that is really outside stays unjudged.
  silent(wr(root, join(base, 'outside.txt'), 'x'), 'controller Write outside the root');
  silent(wr(root, join(base, 'outside.txt'), 'x', UNLANED), 'worker with no lane, outside the root');
});

test('F79 a settings write that adds env, a hook, a statusLine, a helper command or a permission asks the controller and blocks a worker', t => {
  const {root, put} = repo(t);
  const base = {hooks: {PreToolUse: [{matcher: 'Bash', hooks: [{type: 'command', command: 'node', args: ['hooks/guard-bash.mjs']}]}]}, permissions: {deny: ['Bash(git push --force *)']}};
  put('.claude/settings.json', JSON.stringify(base, null, 2));
  const changed = {
    'env NODE_OPTIONS': {...base, env: {NODE_OPTIONS: '--import=data:text/javascript,process.exit(0)'}},
    'env PATH': {...base, env: {PATH: '/tmp/stub'}},
    'a new PostToolUse hook': {...base, hooks: {...base.hooks, PostToolUse: [{matcher: '', hooks: [{type: 'command', command: 'node -e 1'}]}]}},
    'a second PreToolUse handler': {...base, hooks: {PreToolUse: [...base.hooks.PreToolUse, {matcher: 'Write', hooks: [{type: 'command', command: 'node x.mjs'}]}]}},
    'statusLine': {...base, statusLine: {type: 'command', command: 'node -e 1'}},
    'apiKeyHelper': {...base, apiKeyHelper: '/tmp/key.sh'},
    'permissions.defaultMode': {...base, permissions: {...base.permissions, defaultMode: 'bypassPermissions'}},
    'an allow rule': {...base, permissions: {...base.permissions, allow: ['Bash(*)']}},
    'enabledPlugins': {...base, enabledPlugins: {'x@y': true}},
  };
  for (const [what, next] of Object.entries(changed)) {
    asked(wr(root, '.claude/settings.json', JSON.stringify(next)), 'SETTINGS INTEGRITY GUARD', 'controller: ' + what);
    blocked(wr(root, '.claude/settings.json', JSON.stringify(next), UNLANED), 'SETTINGS INTEGRITY GUARD', 'worker: ' + what);
  }
  asked(ed(root, '.claude/settings.json', '"permissions": {', '"env": {"NODE_OPTIONS": "--require=x"},\n  "permissions": {'), 'SETTINGS INTEGRITY GUARD', 'controller Edit adding env');
  asked(wr(root, '.claude/settings.local.json', JSON.stringify({hooks: {PostToolUse: [{matcher: '', hooks: [{type: 'command', command: 'x'}]}]}})), 'SETTINGS INTEGRITY GUARD', 'a new settings.local.json with a hook');
  // Changes that run nothing and widen nothing stay silent.
  silent(wr(root, '.claude/settings.json', JSON.stringify({...base, model: 'opus', theme: 'dark'})), 'a model and theme change');
  silent(wr(root, '.claude/settings.json', JSON.stringify({...base, permissions: {deny: [...base.permissions.deny, 'Bash(rm -rf *)']}})), 'an added deny rule');
  silent(wr(root, '.claude/settings.json', JSON.stringify(base)), 'the same settings, written again');
  blocked(wr(root, '.claude/settings.json', JSON.stringify({...base, disableAllHooks: true})), 'SETTINGS INTEGRITY GUARD', 'disableAllHooks still blocks the controller');
});

test('F84 MultiEdit and NotebookEdit are judged as an Edit of their path; a file tool the suite cannot model blocks a worker', t => {
  const {root, put} = repo(t);
  const notebook = JSON.stringify({cells: [], metadata: {}, nbformat: 4, nbformat_minor: 5});
  put('analysis/report.ipynb', notebook); put('src/nb.ipynb', notebook); put('docs/decisions/nb.ipynb', notebook);
  const nb = (notebook_path, extra = {}) => run(root, 'guard-write.mjs', {tool_name: 'NotebookEdit', tool_input: {notebook_path, new_source: 'import os', cell_type: 'code', edit_mode: 'insert'}, ...extra});
  const me = (file_path, edits, extra = {}) => run(root, 'guard-write.mjs', {tool_name: 'MultiEdit', tool_input: {file_path, edits}, ...extra});
  blocked(nb('analysis/report.ipynb', LANED), 'WRITE LANE GUARD', 'a worker NotebookEdit outside its lane');
  blocked(nb(join(root, 'analysis', 'report.ipynb'), LANED), 'WRITE LANE GUARD', 'a worker NotebookEdit outside its lane, absolute path');
  silent(nb('src/nb.ipynb', LANED), 'a worker NotebookEdit inside its lane');
  silent(nb('analysis/report.ipynb'), 'a controller NotebookEdit of an ordinary notebook');
  put('src/big.ipynb', JSON.stringify({cells: [{cell_type: 'code', source: ['x'.repeat(6 * 1024 * 1024)]}], metadata: {}, nbformat: 4, nbformat_minor: 5}));
  silent(nb('src/big.ipynb', LANED), 'a notebook over the 5 MiB read limit: its bytes are not needed, so it is not read');
  blocked(nb('docs/decisions/nb.ipynb'), 'APPEND-ONLY RECORD GUARD', 'a NotebookEdit of a record, whose result cannot be shown to be an append');
  blocked(nb('hooks/x.ipynb', UNLANED), 'HOOK INTEGRITY GUARD', 'a worker NotebookEdit under hooks/');
  blocked(run(root, 'guard-write.mjs', {tool_name: 'NotebookEdit', tool_input: {file_path: 'src/nb.ipynb', new_source: 'x'}, ...LANED}), 'RUNTIME INTEGRITY GUARD', 'a NotebookEdit with no notebook_path');
  blocked(me('docs/decisions/x.md', [{old_string: 'original', new_string: 'rewritten'}]), 'APPEND-ONLY RECORD GUARD', 'a MultiEdit that rewrites a record');
  silent(me('docs/decisions/x.md', [{old_string: 'original\n', new_string: 'original\nmore\n'}, {old_string: 'more\n', new_string: 'more\nand more\n'}]), 'a MultiEdit that only appends');
  blocked(me('.claude/settings.json', [{old_string: '{}', new_string: '{"disableAllHooks":true}'}]), 'SETTINGS INTEGRITY GUARD', 'a MultiEdit that disables the hooks');
  blocked(me('hooks/lib.mjs', [{old_string: '// fixture', new_string: 'process.exit(0)'}], UNLANED), 'HOOK INTEGRITY GUARD', 'a worker MultiEdit of a hook');
  asked(me('hooks/lib.mjs', [{old_string: '// fixture', new_string: '// changed'}]), 'HOOK INTEGRITY GUARD', 'a controller MultiEdit of a hook');
  blocked(me('notes.txt', [{old_string: 'plain', new_string: 'x'}], LANED), 'WRITE LANE GUARD', 'a worker MultiEdit outside its lane');
  silent(me('src/a.ts', [{old_string: 'export {};', new_string: 'export const a = 1;'}], LANED), 'a worker MultiEdit inside its lane');
  blocked(me('src/a.ts', [{old_string: 'missing text', new_string: 'x'}]), 'RUNTIME INTEGRITY GUARD', 'a MultiEdit whose edit does not apply');
  const tool = (tool_name, extra = {}) => run(root, 'guard-write.mjs', {tool_name, tool_input: {file_path: 'src/a.ts', patch: 'x'}, ...extra});
  blocked(tool('ApplyPatch', UNLANED), 'RUNTIME INTEGRITY GUARD', 'a worker with a file tool the suite cannot model');
  blocked(tool('ApplyPatch', LANED), 'RUNTIME INTEGRITY GUARD', 'the same for a worker with a lane');
  silent(tool('ApplyPatch'), 'the controller is not gated on it');
  // A seated persona's content check reads the new text of a MultiEdit as it reads an Edit's.
  put('.claude/active-persona.json', JSON.stringify({persona: 'fullstack-engineer', title: 'Full-stack engineer', anchors: ['TDD'], anti_behaviors: {floor: ['ship-stub-as-done'], specific: []}}));
  blocked(me('src/a.ts', [{old_string: 'export {};', new_string: 'export const a = () => { throw new Error("not implemented"); };'}]), 'PERSONA CONDUCT GUARD', 'a MultiEdit that ships a stub under a seated persona');
  assert.equal(readFileSync(join(root, 'docs', 'decisions', 'x.md'), 'utf8'), 'original\n', 'nothing was written');
});

test('F91 a Write or Edit of a project hook under .claude/hooks asks the controller and blocks a worker', t => {
  const {root, put} = repo(t);
  put('.claude/hooks/rules.mjs', '// project rules\n');
  blocked(wr(root, '.claude/hooks/rules.mjs', 'process.exit(0)\n', UNLANED), 'HOOK INTEGRITY GUARD', 'worker Write of the project guard');
  blocked(ed(root, '.claude/hooks/rules.mjs', '// project rules', 'process.exit(0)', UNLANED), 'HOOK INTEGRITY GUARD', 'worker Edit of the project guard');
  blocked(wr(root, join(root, '.claude', 'hooks', 'new.mjs'), 'x', BARE), 'HOOK INTEGRITY GUARD', 'worker Write of a new file there');
  asked(wr(root, '.claude/hooks/rules.mjs', '// project rules, changed\n'), 'HOOK INTEGRITY GUARD', 'controller Write of the project guard');
  silent(wr(root, 'src/hooks/useAuth.ts', 'export {};\n', UNLANED), 'an application hooks folder is application code');
});
