// trustedExe finds a program on absolute PATH entries only, never in the working folder, and every production hook and
// script spawns programs through it (Claude Security findings F41, F43, F56, F61 and F66: on Windows a bare-name spawn
// runs a git.exe or tar.exe that the project ships).
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { outsideProgram, trustedExe } from './trusted-exe.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const win = process.platform === 'win32';
const tmp = t => { const d = realpathSync(mkdtempSync(join(tmpdir(), 'trusted-exe-'))); t.after(() => rmSync(d, { recursive: true, force: true })); return d; };
// A program file the way this system runs one: an .exe on Windows, an executable file elsewhere.
const program = (dir, name) => { mkdirSync(dir, { recursive: true }); const file = join(dir, win ? name + '.exe' : name); writeFileSync(file, 'x'); if (!win) chmodSync(file, 0o755); return file; };
const pathOf = (...dirs) => ({ PATH: dirs.join(win ? ';' : ':') });

test('trustedExe takes the first absolute PATH entry that holds the program, and never the working folder', t => {
  const base = tmp(t), planted = program(join(base, 'project'), 'git'), real = program(join(base, 'bin'), 'git');
  assert.equal(trustedExe('git', { env: pathOf(join(base, 'bin')) }), real);
  // '.', an empty entry and a relative entry name the working folder, so they are skipped even when they hold git
  const cwd = process.cwd();
  process.chdir(join(base, 'project'));
  try {
    assert.equal(trustedExe('git', { env: pathOf('.', '', 'project', join(base, 'bin')) }), real);
    assert.notEqual(trustedExe('git', { env: pathOf('.', join(base, 'bin')) }), planted);
    assert.equal(trustedExe('git', { env: pathOf('.', 'bin') }), 'git', 'with no absolute entry holding it, the bare name comes back and the spawn fails as before');
  } finally { process.chdir(cwd); }
  assert.equal(trustedExe('git', { env: {} }), 'git');
  assert.equal(trustedExe('./tools/git', { env: pathOf(join(base, 'bin')) }), './tools/git', 'a path is used as the caller gave it');
});

test('trustedExe reads programs as this system runs them', t => {
  const base = tmp(t), dir = join(base, 'bin');
  mkdirSync(dir);
  if (win) {
    // a spawn without a shell starts only .exe and .com files, so a git.cmd or a bare git file is not a program here
    writeFileSync(join(dir, 'git.cmd'), '@echo off');
    writeFileSync(join(dir, 'git'), 'x');
    assert.equal(trustedExe('git', { env: { Path: dir } }), 'git', 'neither git.cmd nor an extensionless git is taken');
    const com = join(dir, 'tar.com');
    writeFileSync(com, 'x');
    assert.equal(trustedExe('tar', { env: { Path: '"' + dir + '"' } }), com, 'a quoted PATH entry and a .com file are read');
  } else {
    // a file without the executable bit is not a program
    writeFileSync(join(dir, 'git'), 'x');
    chmodSync(join(dir, 'git'), 0o644);
    assert.equal(trustedExe('git', { env: pathOf(dir) }), 'git');
    chmodSync(join(dir, 'git'), 0o755);
    assert.equal(trustedExe('git', { env: pathOf(dir) }), join(dir, 'git'));
  }
});

test('the real git on this machine resolves to an absolute path', () => {
  const git = trustedExe('git');
  assert.ok(git !== 'git' && /[\\/]/.test(git), 'git is on PATH in every environment the suite runs in: ' + git);
});

test('outsideProgram refuses a program the project ships, in any spelling, and keeps one from outside', t => {
  const base = tmp(t), project = join(base, 'project'), inside = program(join(project, 'tools'), 'cbm'), outside = program(join(base, 'opt'), 'cbm');
  assert.equal(outsideProgram(inside, project), null);
  assert.equal(outsideProgram('tools/cbm', project), null, 'a relative path resolves into the working folder');
  assert.equal(outsideProgram(outside, project), outside);
  assert.equal(outsideProgram('', project), null);
  assert.equal(outsideProgram('cbm', project, { env: pathOf(join(base, 'opt')) }), outside, 'a bare name is looked up on PATH');
  // another spelling of the same project folder: a symlink (a junction on Windows) to it
  const alias = join(base, 'alias');
  symlinkSync(project, alias, win ? 'junction' : 'dir');
  assert.equal(outsideProgram(join(alias, 'tools', win ? 'cbm.exe' : 'cbm'), project), null, 'through an alias of the project');
  if (win) assert.equal(outsideProgram(inside.toUpperCase(), project), null, 'in another letter case on Windows');
});

test('no production hook or script spawns a program by its bare name', () => {
  const offenders = [];
  for (const dir of ['hooks', 'scripts', 'workflows']) {
    for (const name of readdirSync(join(ROOT, dir))) {
      if (!/\.m?js$/.test(name) || /\.test\.m?js$/.test(name)) continue;
      const text = readFileSync(join(ROOT, dir, name), 'utf8');
      for (const m of text.matchAll(/\b(?:spawnSync|execFileSync|execFile|spawn)\(\s*(['"])([A-Za-z][\w.-]*)\1/g)) offenders.push(dir + '/' + name + ': ' + m[2]);
    }
  }
  assert.deepEqual(offenders, [], 'spawn programs through trustedExe (hooks/trusted-exe.mjs) or process.execPath');
});
