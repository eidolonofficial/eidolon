// trustedExe finds a program on absolute PATH entries only, never in the working folder, and gives null when it is not
// there; every production hook and script starts programs through it (Claude Security findings F41, F43, F56, F61 and
// F66: on Windows a bare-name spawn runs a git.exe or tar.exe that the project ships).
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileTrusted, spawnTrusted, trustedExe, userProgram } from './trusted-exe.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const win = process.platform === 'win32';
const tmp = t => { const d = realpathSync(mkdtempSync(join(tmpdir(), 'trusted-exe-'))); t.after(() => rmSync(d, { recursive: true, force: true })); return d; };
// A program file the way this system runs one: an .exe on Windows, an executable file elsewhere.
const program = (dir, name) => { mkdirSync(dir, { recursive: true }); const file = join(dir, win ? name + '.exe' : name); writeFileSync(file, 'x'); if (!win) chmodSync(file, 0o755); return file; };
const pathOf = (...dirs) => ({ PATH: dirs.join(win ? ';' : ':') });

test('trustedExe takes the first absolute PATH entry that holds the program, never the working folder, and null when none does', t => {
  const base = tmp(t), planted = program(join(base, 'project'), 'git'), real = program(join(base, 'bin'), 'git');
  assert.equal(trustedExe('git', { env: pathOf(join(base, 'bin')) }), real);
  const cwd = process.cwd();
  process.chdir(join(base, 'project'));
  try {
    // '.', an empty entry and a relative entry name the working folder, so they are skipped even when they hold git
    assert.equal(trustedExe('git', { env: pathOf('.', '', 'project', join(base, 'bin')) }), real);
    assert.notEqual(trustedExe('git', { env: pathOf('.', join(base, 'bin')) }), planted);
    // no absolute entry holds it: null, never the bare name, which a spawn would look up in the working folder again
    assert.equal(trustedExe('git', { env: pathOf('.', 'bin') }), null);
    const r = spawnTrusted('git', ['--version'], { env: pathOf('.'), encoding: 'utf8' });
    assert.equal(r.error?.code, 'ENOENT', 'a missing program fails as a missing program fails');
    assert.equal(r.status, null);
    assert.throws(() => execFileTrusted('git', ['--version'], { env: pathOf('.') }), /git was not found on PATH/);
  } finally { process.chdir(cwd); }
  assert.equal(trustedExe('git', { env: {} }), null);
  assert.equal(trustedExe('./tools/git', { env: pathOf(join(base, 'bin')) }), null, 'a path is not a program name');
});

test('trustedExe reads programs as this system runs them', t => {
  const base = tmp(t), dir = join(base, 'bin');
  mkdirSync(dir);
  if (win) {
    // a spawn without a shell starts only .exe and .com files, so a git.cmd or an extensionless git is not a program
    writeFileSync(join(dir, 'git.cmd'), '@echo off');
    writeFileSync(join(dir, 'git'), 'x');
    assert.equal(trustedExe('git', { env: { Path: dir } }), null);
    const com = join(dir, 'tar.com');
    writeFileSync(com, 'x');
    assert.equal(trustedExe('tar', { env: { Path: '"' + dir + '"' } }), com, 'a quoted PATH entry and a .com file are read');
    assert.equal(trustedExe('tar', { env: { Path: '\\\\server\\share\\bin' } }), null, 'a UNC PATH entry is not read');
  } else {
    // a file without the executable bit is not a program
    writeFileSync(join(dir, 'git'), 'x');
    chmodSync(join(dir, 'git'), 0o644);
    assert.equal(trustedExe('git', { env: pathOf(dir) }), null);
    chmodSync(join(dir, 'git'), 0o755);
    assert.equal(trustedExe('git', { env: pathOf(dir) }), join(dir, 'git'));
  }
});

test('the real git on this machine resolves to an absolute path, and spawnTrusted runs it', () => {
  const git = trustedExe('git');
  assert.ok(git && /[\\/]/.test(git), 'git is on PATH in every environment the suite runs in: ' + git);
  const r = spawnTrusted('git', ['--version'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^git version /);
});

test('userProgram takes the named program at a local path the user gave, as its real path, and nothing else', t => {
  const base = tmp(t), name = 'codebase-memory-mcp';
  const good = program(join(base, 'opt'), name), other = program(join(base, 'opt'), 'calc'), onPath = program(join(base, 'bin'), name);
  const noPath = { env: {} }, withPath = { env: pathOf(join(base, 'bin')) };
  assert.equal(userProgram(good, name, noPath), realpathSync.native(good));
  assert.equal(userProgram(other, name, noPath), null, 'another program, whatever the user file says');
  assert.equal(userProgram('opt/' + name, name, noPath), null, 'a relative path');
  assert.equal(userProgram('', name, withPath), onPath, 'no user entry: the program of that name on PATH');
  assert.equal(userProgram(other, name, withPath), onPath, 'a refused entry falls back to PATH');
  // a link named like the program that points at another one is judged by its real path
  const link = join(base, 'links', win ? name + '.exe' : name);
  mkdirSync(join(base, 'links'));
  try { symlinkSync(other, link, 'file'); } catch { writeFileSync(link, 'x'); }
  const viaLink = userProgram(link, name, noPath);
  assert.ok(viaLink === null || viaLink === realpathSync.native(link), 'a link to another program is refused; a plain file of that name is its own real path');
  if (win) {
    assert.equal(userProgram('\\\\server\\share\\' + name + '.exe', name, noPath), null, 'a UNC share');
    assert.equal(userProgram('\\\\?\\' + good, name, noPath), null, 'a device path');
  } else {
    assert.equal(userProgram('//server/share/' + name, name, noPath), null, 'a // network path');
  }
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
  assert.deepEqual(offenders, [], 'start programs through spawnTrusted or execFileTrusted (hooks/trusted-exe.mjs), or process.execPath');
});
