// Tests for the follow-up items left open after the 2026-12-01 scan fixes: how a Write or Edit outside the project is
// placed (items 1, 2, 4 and 5), the .git/hooks exclusion (3), and the raw shell nets (6, 7 and 9). Same rules as the
// scan-fix files: every case drives the real hook entry point (or an exported evaluator) in a throwaway git repo with the
// hook JSON on stdin, and nothing under test is executed. A folder link (a junction on Windows, which needs no privilege)
// runs on every system; a file link runs where the system lets the test make one, next to folder-link assertions that
// cover the same item everywhere.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync, execFileSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync, symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, relative} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {normalizeEvent} from './operation.mjs';
import {evalDeletion} from './deletion-guard.mjs';
import {evalProtectedPaths} from './protected-paths-guard.mjs';
import {evalHookIntegrity} from './hook-integrity-guard.mjs';

const HOOKS = dirname(fileURLToPath(import.meta.url));
const WIN = process.platform === 'win32';
const LANED = {agent_id: 'w1', agent_type: 'builder'}; // a worker held to src/**
const UNLANED = {agent_id: 'w2', agent_type: 'general-purpose'}; // a worker type with no entry in agent-scopes.json
const BARE = {agent_id: 'w3'}; // a worker whose input carries no agent_type

const scratch = (t, prefix) => {
  const d = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
  t.after(() => rmSync(d, {recursive: true, force: true}));
  return d;
};
// A throwaway git repository. With deep, the root sits two folders below the temp folder, so the temp folder is outside it.
function repo(t, {deep = false} = {}) {
  const base = scratch(t, 'eidolon-close-');
  const root = deep ? join(base, 'eidolon-close-parent', 'project') : base;
  mkdirSync(root, {recursive: true});
  execFileSync('git', ['init', '-q'], {cwd: root});
  const put = (path, text) => { const file = join(root, path); mkdirSync(dirname(file), {recursive: true}); writeFileSync(file, text); };
  put('docs/decisions/x.md', 'original\n');
  put('docs/fixes/FIX-1.md', 'original\n');
  put('DECISIONS.md', 'original\n');
  put('hooks/guard-bash.mjs', '// fixture\n');
  put('hooks/lib.mjs', '// fixture\n');
  put('src/a.ts', 'export {};\n');
  put('build/out.txt', 'x\n');
  put('.claude/settings.json', '{}\n');
  put('.claude/agent-scopes.json', JSON.stringify({builder: {read: ['**'], write: ['src/**']}}));
  return {root, base, put};
}
// A folder link: a junction on Windows, a symlink elsewhere. Its target need not exist.
const folderLink = (target, at) => symlinkSync(target, at, WIN ? 'junction' : 'dir');
const tryLink = (target, at, type) => { try { symlinkSync(target, at, type); return true; } catch { return false; } };
const run = (root, script, event, {flags = [], env} = {}) => spawnSync(process.execPath, [...flags, join(HOOKS, script), '--project', root], {
  cwd: root, encoding: 'utf8', timeout: 20000, env: env ? {...process.env, ...env} : process.env,
  input: JSON.stringify({cwd: root, session_id: 's1', ...event}),
});
const write = (file_path, content) => ({tool_name: 'Write', tool_input: {file_path, content}});
const wr = (root, file_path, content, extra = {}) => run(root, 'guard-write.mjs', {...write(file_path, content), ...extra});
const sh = (root, command, extra = {}) => run(root, 'guard-bash.mjs', {tool_name: 'Bash', tool_input: {command}, ...extra});
const ps = (root, command, extra = {}) => run(root, 'guard-bash.mjs', {tool_name: 'PowerShell', tool_input: {command}, ...extra});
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
const notBlocked = (r, what) => assert.notEqual(r.status, 2, `${what}: expected no block\nstderr: ${r.stderr}`);

test('item 1: a link chain too deep to follow asks the controller and blocks a worker; a chain of eight, or a link, that leads into the project is refused', t => {
  const {root, base, put} = repo(t, {deep: true});
  // The event cwd is another spelling of the root, so a relative path is placed from it, outside the root.
  const cwd = join(base, 'cwd-link');
  folderLink(root, cwd);
  // Dangling folder links, each to the next; the last points at a folder in the project's hooks that is not there yet.
  const chain = (name, length) => {
    let to = join(root, 'hooks', name + '-not-yet');
    for (let i = length; i >= 1; i--) { const at = join(base, name + i); folderLink(to, at); to = at; }
  };
  chain('nine', 9);
  chain('eight', 8);
  const rel = (name, extra = {}) => run(root, 'guard-write.mjs', {...write(`../${name}1/x.mjs`, 'process.exit(0)\n'), cwd, ...extra});
  asked(rel('nine'), 'RUNTIME INTEGRITY GUARD', 'controller, nine links: where the write lands cannot be told');
  blocked(rel('nine', UNLANED), 'RUNTIME INTEGRITY GUARD', 'worker with no lane, nine links');
  blocked(rel('nine', BARE), 'RUNTIME INTEGRITY GUARD', 'worker with no agent_type, nine links');
  blocked(rel('nine', LANED), 'WRITE LANE GUARD', 'a worker with a lane hears it from the lane guard');
  // Eight links are followed: the write lands inside the project, so it is not outside, and it is refused as written.
  blocked(rel('eight'), 'RUNTIME INTEGRITY GUARD', 'controller, eight links into the project');
  blocked(rel('eight', UNLANED), 'RUNTIME INTEGRITY GUARD', 'worker with no lane, eight links into the project');
  // One link from the same cwd into the installed runtime or the actor state: placed from the cwd as spelled it is inside.
  put('.claude/skills/eidolon/SKILL.md', 'fixture\n');
  put('.eidolon/sessions/k/actors/a/persona.json', '{}\n');
  folderLink(join(root, '.claude', 'skills', 'eidolon'), join(base, 'skill'));
  folderLink(join(root, '.eidolon'), join(base, 'state'));
  const from = (file_path, extra = {}) => run(root, 'guard-write.mjs', {...write(file_path, 'x'), cwd, ...extra});
  blocked(from('../skill/SKILL.md'), 'RUNTIME INTEGRITY GUARD', 'controller, a relative path into the installed runtime');
  blocked(from('../skill/SKILL.md', UNLANED), 'RUNTIME INTEGRITY GUARD', 'worker with no lane, the installed runtime');
  blocked(from('../state/sessions/k/actors/a/persona.json', UNLANED), 'RUNTIME INTEGRITY GUARD', 'worker with no lane, actor state');
  folderLink(join(root, 'docs'), join(base, 'recs'));
  blocked(run(root, 'append-only-record-guard.mjs', {...write('../recs/decisions/x.md', 'rewritten\n'), cwd}), 'APPEND-ONLY RECORD GUARD', 'the record guard on its own, a relative path into the records');
  // Spelled absolutely, the same chains are another spelling of a place in the project, refused for every actor.
  blocked(wr(root, join(base, 'nine1', 'x.mjs'), 'x'), 'RUNTIME INTEGRITY GUARD', 'controller, nine links, absolute path');
  blocked(wr(root, join(base, 'nine1', 'x.mjs'), 'x', UNLANED), 'RUNTIME INTEGRITY GUARD', 'worker, nine links, absolute path');
  // An ordinary relative path outside the root stays outside.
  silent(run(root, 'guard-write.mjs', {...write('../plain-notes.md', 'x'), cwd}), 'controller, a relative path to an ordinary outside file');
});

test('item 2: an outside write is judged by its spelling and its real spelling as well as by where it lands', t => {
  const {root} = repo(t);
  const other = scratch(t, 'eidolon-close-other-');
  const mk = (path, text) => { const file = join(other, path); mkdirSync(dirname(file), {recursive: true}); writeFileSync(file, text); };
  // Spelled protected, lands somewhere innocent: a .claude folder that is a link to a dotfiles folder (a settings reader
  // opens .claude/settings.json and gets what the write puts in dotfiles/settings.json).
  mk('home/dotfiles/settings.json', '{}\n');
  folderLink(join(other, 'home', 'dotfiles'), join(other, 'home', '.claude'));
  const settings = join(other, 'home', '.claude', 'settings.json');
  blocked(wr(root, settings, '{"disableAllHooks":true}'), 'SETTINGS INTEGRITY GUARD', 'controller: a settings file spelled through a folder link, disabling hooks');
  asked(wr(root, settings, '{"env":{"NODE_OPTIONS":"--require=x"}}'), 'INTEGRITY GUARD', 'controller: the same settings file, adding env');
  blocked(wr(root, settings, '{}', UNLANED), 'RUNTIME INTEGRITY GUARD', 'worker with no lane: the same settings file');
  // A .git folder, a records folder and a hooks folder, each a link to an innocently named folder.
  mk('repo/gitdir/config', '[core]\n');
  folderLink(join(other, 'repo', 'gitdir'), join(other, 'repo', '.git'));
  mk('rec/notes/decisions/x.md', 'x\n');
  folderLink(join(other, 'rec', 'notes'), join(other, 'rec', 'docs'));
  mk('tool/plain/guard-bash.mjs', '// x\n');
  folderLink(join(other, 'tool', 'plain'), join(other, 'tool', 'hooks'));
  for (const p of ['repo/.git/config', 'rec/docs/decisions/x.md', 'tool/hooks/guard-bash.mjs']) {
    blocked(wr(root, join(other, p), 'x\n', UNLANED), 'RUNTIME INTEGRITY GUARD', 'worker with no lane, spelled ' + p);
    blocked(wr(root, join(other, p), 'x\n', BARE), 'RUNTIME INTEGRITY GUARD', 'worker with no agent_type, spelled ' + p);
    asked(wr(root, join(other, p), 'x\n'), 'RUNTIME INTEGRITY GUARD', 'controller, spelled ' + p);
  }
  // Spelled innocent, protected in its real spelling: a link to a .git folder, through a dangling link inside that .git
  // to an innocent place. git opens .git/info/attributes and gets what the write puts there.
  mkdirSync(join(other, 'n', '.git'), {recursive: true});
  folderLink(join(other, 'n', 'elsewhere-info'), join(other, 'n', '.git', 'info'));
  folderLink(join(other, 'n', '.git'), join(other, 'n', 'A'));
  blocked(wr(root, join(other, 'n', 'A', 'info', 'attributes'), '* filter=x\n', UNLANED), 'RUNTIME INTEGRITY GUARD', 'worker with no lane, a .git reached only in the real spelling');
  asked(wr(root, join(other, 'n', 'A', 'info', 'attributes'), '* filter=x\n'), 'RUNTIME INTEGRITY GUARD', 'controller, the same');
  // Spelled innocent, lands protected (judged before this change as well): a folder link to a .git folder not there yet.
  folderLink(join(other, 'p', '.git'), join(other, 'p-innocent'));
  mkdirSync(join(other, 'p'));
  blocked(wr(root, join(other, 'p-innocent', 'config'), '[core]\n', UNLANED), 'RUNTIME INTEGRITY GUARD', 'worker with no lane, a link that lands in a .git');
  // File links where the system can make them: a settings file that is itself a link to a dotfile, and a settings file
  // reached through a folder link whose own name is innocent.
  mk('h3/dot.json', '{}\n');
  mkdirSync(join(other, 'h3', '.claude'), {recursive: true});
  const fileLinks = tryLink(join(other, 'h3', 'dot.json'), join(other, 'h3', '.claude', 'settings.json'), 'file');
  t.diagnostic('file links could be made: ' + fileLinks);
  if (fileLinks) {
    blocked(wr(root, join(other, 'h3', '.claude', 'settings.json'), '{"disableAllHooks":true}'), 'SETTINGS INTEGRITY GUARD', 'controller: a dotfiles settings link, disabling hooks');
    blocked(wr(root, join(other, 'h3', '.claude', 'settings.json'), '{}', UNLANED), 'RUNTIME INTEGRITY GUARD', 'worker: a dotfiles settings link');
    mk('m/inn.txt', '{}\n');
    mkdirSync(join(other, 'm', '.claude'), {recursive: true});
    symlinkSync(join(other, 'm', 'inn.txt'), join(other, 'm', '.claude', 'settings.json'), 'file');
    folderLink(join(other, 'm', '.claude'), join(other, 'm', 'A'));
    blocked(wr(root, join(other, 'm', 'A', 'settings.json'), '{"disableAllHooks":true}'), 'SETTINGS INTEGRITY GUARD', 'controller: a settings file only in the real spelling');
  }
  // An outside write of no protected shape, in any spelling, stays unjudged.
  mk('plain-target/plan.md', 'x\n');
  folderLink(join(other, 'plain-target'), join(other, 'plain-link'));
  silent(wr(root, join(other, 'plain-link', 'plan.md'), 'x', UNLANED), 'worker with no lane, an innocent link to an innocent folder');
  silent(wr(root, join(other, 'notes', 'plan.md'), 'x'), 'controller, an ordinary outside file');
});

test('item 3: a nested repository .git/hooks is a git directory; only the project .git/hooks keeps the hook verdicts', t => {
  const {root, put} = repo(t);
  put('vendor/lib/.git/config', '[core]\n');
  put('vendor/lib/.git/hooks/pre-commit.sample', '#!/bin/sh\n');
  for (const p of ['vendor/lib/.git/hooks/pre-commit', 'vendor/lib/.git/hooks/post-checkout', 'a/b/.git/hooks/pre-push']) {
    blocked(wr(root, p, '#!/bin/sh\nnode -e 1\n'), 'RUNTIME INTEGRITY GUARD', 'controller: ' + p);
    blocked(wr(root, p, '#!/bin/sh\n', UNLANED), 'RUNTIME INTEGRITY GUARD', 'worker with no lane: ' + p);
  }
  blocked(wr(root, join(root, 'vendor', 'lib', '.git', 'hooks', 'pre-commit'), '#!/bin/sh\n', BARE), 'RUNTIME INTEGRITY GUARD', 'worker with no agent_type, absolute path');
  asked(wr(root, '.git/hooks/pre-commit', '#!/bin/sh\n'), 'HOOK INTEGRITY GUARD', 'controller: the project .git/hooks asks as before');
  blocked(wr(root, '.git/hooks/pre-commit', '#!/bin/sh\n', UNLANED), 'HOOK INTEGRITY GUARD', 'worker: the project .git/hooks blocks as before');
  silent(wr(root, 'src/githooks/pre-commit.ts', 'export {};\n'), 'a folder that only names git hooks is application code');
});

test('item 4: a dangling link anywhere in the chain is followed to where the write lands, so it is not read as outside', t => {
  const {root, base} = repo(t, {deep: true});
  // A dangling link to a dangling link into the records.
  folderLink(join(root, 'docs', 'decisions', 'later'), join(base, 'b'));
  folderLink(join(base, 'b'), join(base, 'a'));
  // An existing link to a folder that holds a dangling link into the hooks.
  mkdirSync(join(base, 'realdir'));
  folderLink(join(root, 'hooks', 'later'), join(base, 'realdir', 'dl'));
  folderLink(join(base, 'realdir'), join(base, 'e'));
  // A dangling link whose target runs through an existing link and then a dangling one, into .claude.
  folderLink(join(root, '.claude', 'later'), join(base, 'realdir', 'dl2'));
  folderLink(join(base, 'e', 'dl2'), join(base, 'm'));
  // Two dangling links that point at each other.
  folderLink(join(base, 'loop2'), join(base, 'loop1'));
  folderLink(join(base, 'loop1'), join(base, 'loop2'));
  const cases = [['a', 'x.md'], ['e/dl', 'x.mjs'], ['m', 'settings.local.json'], ['loop1', 'x.md']];
  // A relative link, where the system lets the test make one (junctions are always absolute).
  const relLink = tryLink(relative(base, join(root, 'hooks', 'rel-later')), join(base, 'rel'), 'dir');
  t.diagnostic('a relative folder link could be made: ' + relLink);
  if (relLink) cases.push(['rel', 'x.mjs']);
  for (const [via, file] of cases) {
    const path = join(base, ...via.split('/'), file);
    blocked(wr(root, path, 'x'), 'RUNTIME INTEGRITY GUARD', 'controller through ' + via);
    blocked(wr(root, path, 'x', UNLANED), 'RUNTIME INTEGRITY GUARD', 'worker with no lane through ' + via);
  }
  blocked(run(root, 'append-only-record-guard.mjs', write(join(base, 'a', 'x.md'), 'x')), 'APPEND-ONLY RECORD GUARD', 'the record guard on its own, through a dangling chain');
});

// A preload for the hook process: the file system reports no inode numbers. With EIDOLON_TEST_OWN_VOLUME set, only that
// folder and what is under it keep their device; every other path reports another device.
const NO_INODES = `import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {isAbsolute, relative, resolve, sep} from 'node:path';
const real = fs.statSync, own = process.env.EIDOLON_TEST_OWN_VOLUME;
fs.statSync = function (path, options) {
  const s = real.call(this, path, options);
  if (!s || !options || !options.bigint) return s;
  const r = own ? relative(own, resolve(String(path))) : '';
  const apart = Boolean(own) && (r === '..' || r.startsWith('..' + sep) || isAbsolute(r));
  return {...s, ino: 0n, dev: apart ? s.dev + 1n : s.dev};
};
syncBuiltinESMExports();
`;

test('item 5: where the file system reports no inode numbers, an outside path on the project device cannot be told apart from it and fails closed', t => {
  const {root} = repo(t);
  const other = scratch(t, 'eidolon-close-other-');
  const preload = join(other, 'no-inodes.mjs');
  writeFileSync(preload, NO_INODES);
  const flags = ['--import', pathToFileURL(preload).href];
  const plan = write(join(other, 'notes', 'plan.md'), 'x');
  silent(run(root, 'guard-write.mjs', plan), 'control: with inode numbers an outside file is told apart from the project');
  blocked(run(root, 'guard-write.mjs', plan, {flags}), 'RUNTIME INTEGRITY GUARD', 'controller: no inode numbers, an outside path on the project device');
  blocked(run(root, 'guard-write.mjs', {...plan, ...UNLANED}, {flags}), 'RUNTIME INTEGRITY GUARD', 'worker with no lane: the same');
  silent(run(root, 'guard-write.mjs', plan, {flags, env: {EIDOLON_TEST_OWN_VOLUME: root}}), 'no inode numbers, a path on another device is still outside');
  silent(run(root, 'guard-write.mjs', write('src/a.ts', 'export const a = 1;\n'), {flags}), 'an in-root write does not need identity');
});

test('item 6: an unparseable line with -n in a short cluster that ends in a glued value blocks', t => {
  const {root} = repo(t);
  for (const c of ["git commit -nC@ && echo 'open", "git commit -a -anC@ && echo 'open", "git commit -nCHEAD~1 && echo 'open", "git commit -nt./tpl && echo 'open",
    "git -c user.name=x commit -anF./msg.txt && echo 'open", "GIT commit -nC@ && echo 'open"])
    blocked(sh(root, c), 'RUNTIME INTEGRITY GUARD', c);
  // An n inside the value of an option that takes one is not a flag.
  for (const c of ["git commit -C@ && echo 'open", "git commit -aC@ && echo 'open", "git commit -Cnote@ && echo 'open"])
    asked(sh(root, c), 'RUNTIME INTEGRITY GUARD', c);
});

test('item 7: the PowerShell aliases ri, rd and erase count as deletes in the raw nets', t => {
  const {root} = repo(t);
  const event = command => normalizeEvent({cwd: root, session_id: 's1', tool_name: 'PowerShell', tool_input: {command}}, root);
  for (const verb of ['ri', 'rd', 'erase']) {
    // A script block the parser does not model: the raw nets judge it, as they judge Remove-Item.
    blocked(ps(root, `if ($true) { ${verb} docs/fixes/FIX-1.md }`), 'DELETION GUARD', verb + ' of a record');
    blocked(ps(root, `if ($true) { ${verb} hooks -Recurse }`), 'HOOK INTEGRITY GUARD', verb + ' of the hooks');
    blocked(ps(root, `if ($true) { ${verb} .git -Recurse -Force }`), 'GUARD', verb + ' of .git');
    assert.equal(evalDeletion(event(`if ($true) { ${verb} DECISIONS.md }`))?.kind, 'block', 'the deletion net on its own: ' + verb);
    assert.equal(evalProtectedPaths(event(`if ($true) { ${verb} .git -Recurse -Force }`))?.kind, 'block', 'the protected-paths net on its own: ' + verb);
    assert.equal(evalProtectedPaths(event(`if ($true) { ${verb} references/persona-template.md }`))?.kind, 'block', 'the protected-paths net on its own, the persona template: ' + verb);
    assert.equal(evalHookIntegrity(event(`if ($true) { ${verb} hooks -Recurse }`))?.kind, 'block', 'the hook-integrity net on its own: ' + verb);
    // A line the tokenizer cannot parse: the runtime guard's raw pattern.
    blocked(ps(root, `${verb} docs/fixes -Recurse; echo 'open`), 'RUNTIME INTEGRITY GUARD', verb + ' on an unparseable line');
    // An ordinary folder is not a protected path.
    notBlocked(ps(root, `if ($true) { ${verb} build/out.txt }`), verb + ' of an ordinary file');
    assert.equal(evalDeletion(event(`if ($true) { ${verb} build/out.txt }`)), null, 'the deletion net, an ordinary file: ' + verb);
  }
});

test('item 9: quotes inside a substitution or an inline body are removed before the name nets read it', t => {
  const {root} = repo(t);
  for (const c of [`echo "$(g''it config core.fsmonitor x)"`, `echo "$(g""it config core.sshCommand x)"`, "echo `g''it config core.fsmonitor x`",
    `bash -c "g''it config core.fsmonitor x"`, `x=$(gi''t -c core.fsmonitor=x status)`])
    asked(sh(root, c), 'RUNTIME INTEGRITY GUARD', c);
  for (const c of [`echo "$(date +'%Y')"`, 'x=$(git rev-parse --show-toplevel)', `echo "$(printf '%s' done)"`, `bash -c 'echo "it is done"'`])
    silent(sh(root, c), c);
});
