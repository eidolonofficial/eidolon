// Tests for two findings the automated review raised on the commit-quality closure (docs/fixes/FIX-2026-12-02-close-freeze.md):
// an unquoted brace group in a git argument, which bash expands before git reads it, and a PowerShell write to the environment that
// the setter list does not name. Every case drives the wired entry point (guard-bash.mjs) in a throwaway git repo with hook JSON on
// stdin; nothing the guard judges is executed. The hook runs with an empty home directory, so no alias from the machine's git config
// takes part.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync, execFileSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const HOOKS = dirname(fileURLToPath(import.meta.url));

function repo(t) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'eidolon-close-freeze-')));
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), 'eidolon-close-freeze-home-')));
  t.after(() => { rmSync(root, {recursive: true, force: true}); rmSync(home, {recursive: true, force: true}); });
  execFileSync('git', ['init', '-q', '-b', 'main'], {cwd: root});
  const put = (path, text) => { const file = join(root, path); mkdirSync(dirname(file), {recursive: true}); writeFileSync(file, text); };
  put('docs/decisions/x.md', 'original\n');
  put('src/a.ts', 'export {};\n');
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'add', '-A'], {cwd: root});
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'base'], {cwd: root});
  return {root, home};
}
const run = ({root, home}, event) => spawnSync(process.execPath, [join(HOOKS, 'guard-bash.mjs'), '--project', root], {
  cwd: root, encoding: 'utf8', timeout: 20000, input: JSON.stringify({cwd: root, session_id: 's1', ...event}),
  env: {...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, '.config')},
});
const sh = (r, command) => run(r, {tool_name: 'Bash', tool_input: {command}});
const ps = (r, command) => run(r, {tool_name: 'PowerShell', tool_input: {command}});
const reason = r => { try { const o = JSON.parse(r.stdout || '{}').hookSpecificOutput; return o?.permissionDecision === 'ask' ? o.permissionDecisionReason : null; } catch { return null; } };
const asked = (r, why, what) => {
  assert.equal(r.status, 0, `${what}: expected ask (exit 0), got exit ${r.status}\nstderr: ${r.stderr}`);
  const text = reason(r);
  assert.ok(text, `${what}: expected ask, got stdout: ${r.stdout}`);
  assert.match(text, why, what);
};
const blocked = (r, why, what) => {
  assert.equal(r.status, 2, `${what}: expected block, got exit ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
  assert.match(r.stderr, /COMMIT QUALITY GUARD/, what);
  assert.match(r.stderr, why, what);
};
const silent = (r, what) => assert.ok(r.status === 0 && r.stdout === '', `${what}: expected silent allow, got exit ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);

test('a brace group in a git argument is judged as bash expands it, so the hook-skip and force blocks stay blocks', t => {
  const r = repo(t);
  blocked(sh(r, 'git commit {--no-verify,-m} x'), /no-verify|hook/i, 'commit {--no-verify,-m} x is git commit --no-verify -m x');
  blocked(sh(r, 'git commit -{n,m} x'), /no-verify|hook/i, 'commit -{n,m} x is git commit -n -m x');
  blocked(sh(r, 'git push {--force,origin} main'), /force/i, 'push {--force,origin} main is git push --force origin main');
  blocked(sh(r, 'git push origin {+main,x}'), /force|\+/i, 'a + refspec made by a brace group');
  // A group bash does not expand (inside quotes, or in the message) changes nothing.
  silent(sh(r, 'git commit -m "fix {a,b} parsing"'), 'a brace group inside the quoted message');
  silent(sh(r, "git log --format='{%h,%s}' -1"), 'a quoted brace group in a read-only format string');
  silent(sh(r, 'git status'), 'control: plain git status');
});

test('a brace group the reader cannot expand asks', t => {
  const r = repo(t);
  asked(sh(r, 'git commit {--no-verify,$(echo -m)} x'), /brace groups/, 'a group joined to a substitution');
});

test('a PowerShell command that runs git and writes the environment in a way the setter list does not name asks', t => {
  const r = repo(t);
  const WRITES = /writes an environment variable and also runs git/;
  asked(ps(r, '$env:GIT_DIR ??= "C:/x"; git status'), WRITES, '??= on a git variable');
  asked(ps(r, '$env:GIT_EXEC_PATH = "C:/x"; git status'), WRITES, 'a git variable the setter list does not name');
  asked(ps(r, '$env:EDITOR = "x"; git commit --amend'), WRITES, 'an editor git starts');
  asked(ps(r, '$env:PATH = "C:/x;" + $env:PATH; git status'), WRITES, 'PATH, which picks the programs git starts');
  asked(ps(r, '$env:PROGRAMDATA = "C:/x"; git status'), WRITES, 'PROGRAMDATA, which holds the system config of Git for Windows');
  asked(ps(r, '$n = "GIT_DIR"; [Environment]::SetEnvironmentVariable($n, "C:/x"); git status'), WRITES, 'a variable as the name');
  asked(ps(r, "[Environment]::SetEnvironmentVariable('GIT_' + 'DIR', 'C:/x'); git status"), WRITES, 'a name built from pieces');
  asked(ps(r, 'Copy-Item env:PATH env:GIT_DIR; git status'), WRITES, 'Copy-Item onto env:');
  asked(ps(r, 'Rename-Item env:FOO GIT_DIR; git status'), WRITES, 'Rename-Item names its target in its own way');
  asked(ps(r, 'Set-Location env:; Set-Item GIT_DIR C:/x; git status'), WRITES, 'a relative item after Set-Location env:');
  asked(ps(r, 'Set-Item Microsoft.PowerShell.Core' + String.fromCharCode(92) + 'Environment::GIT_DIR C:/x; git status'), WRITES, 'the provider-qualified path');
  asked(ps(r, "New-PSDrive -Name E -PSProvider Environment -Root ''; Set-Item E:GIT_DIR C:/x; git status"), WRITES, 'a drive mapped to the Environment provider');
  silent(ps(r, "[Environment]::GetEnvironmentVariable('HOME'); git status"), 'reading a variable through [Environment]');
  silent(ps(r, '$env:NODE_ENV = "test"; git status'), 'a known-harmless variable next to git');
  silent(ps(r, "[Environment]::SetEnvironmentVariable('NODE_ENV', 'x'); git status"), 'a known-harmless literal name');
  silent(ps(r, '$env:PATH -split ";" | Select-Object -First 1; git status'), 'reading the environment is not a write');
  silent(ps(r, '$env:GIT_DIR ??= "C:/x"; npm --version'), 'a git variable with no git in the command');
});
