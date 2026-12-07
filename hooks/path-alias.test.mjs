// hooks/path-alias.test.mjs
//
// confinedPath resolves a path inside a root and refuses what leaves it. scripts/install.mjs confines every path it
// writes with it. Until 0.2 this file also tested the event paths of the guard pack; those cases left with the pack in 0.3.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { confinedPath, canonicalPath, ALIAS_PATH } from './confined-path.mjs';

const link = (target, path) => symlinkSync(target, path, process.platform === 'win32' ? 'junction' : 'dir');
function base(t) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'eidolon-alias-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('a path inside the root resolves to its real spelling, whether it exists yet or not, relative or absolute', t => {
  const root = join(base(t), 'project'); mkdirSync(join(root, 'docs'), { recursive: true }); writeFileSync(join(root, 'docs', 'a.md'), 'x');
  assert.equal(confinedPath(root, root, 'docs/a.md'), join(root, 'docs', 'a.md'));
  assert.equal(confinedPath(root, root, join(root, 'docs', 'a.md')), join(root, 'docs', 'a.md'));
  assert.equal(confinedPath(root, root, '.claude/skills/eidolon'), join(root, '.claude', 'skills', 'eidolon'), 'an absent tail is appended unchanged');
  assert.equal(confinedPath(root, join(root, 'docs'), 'a.md'), join(root, 'docs', 'a.md'), 'a relative name resolves against the working directory');
});

test('an approved root alias maps to the canonical root without accepting interior symlinks', t => {
  const b = base(t), actual = join(b, 'actual'), alias = join(b, 'approved-alias'); mkdirSync(actual);
  link(actual, alias);
  writeFileSync(join(actual, 'DECISIONS.md'), 'prior\n');
  assert.equal(confinedPath(alias, alias, join(alias, 'DECISIONS.md')), join(realpathSync.native(actual), 'DECISIONS.md'));
  const outside = join(b, 'outside'); mkdirSync(outside); writeFileSync(join(outside, 'private.txt'), 'not in project');
  link(outside, join(actual, 'outside-link'));
  assert.throws(() => confinedPath(alias, alias, join(alias, 'outside-link', 'private.txt')), /Symlink/);
  assert.throws(() => confinedPath(alias, outside, 'private.txt'), /Working directory escapes/);
});

test('a path that leaves the root is refused: by .., by an absolute path outside, and by another spelling that leads back inside', t => {
  const b = base(t), root = join(b, 'project'), other = join(b, 'other'); mkdirSync(root); mkdirSync(other);
  assert.throws(() => confinedPath(root, root, '../other/x.txt'), /Path escapes project/);
  assert.throws(() => confinedPath(root, root, join(other, 'x.txt')), /Path escapes project/);
  assert.throws(() => confinedPath(root, root, root), /Path escapes project/, 'the root itself is not a path inside it');
  const door = join(other, 'door'); link(root, door);
  assert.throws(() => confinedPath(root, root, join(door, 'x.txt')), new RegExp(ALIAS_PATH));
});

test('a name that is not a usable path is refused', t => {
  const root = base(t);
  for (const name of ['', null, 7, 'a\nb', 'a\rb', 'a' + String.fromCharCode(0) + 'b']) assert.throws(() => confinedPath(root, root, name), /Invalid path/, JSON.stringify(name));
  if (process.platform === 'win32') assert.throws(() => confinedPath(root, root, 'file.txt:stream'), /Invalid path/, 'an NTFS alternate data stream');
});

test('canonicalPath gives the real spelling of the deepest existing ancestor and appends the rest', t => {
  const b = base(t), actual = join(b, 'actual'), alias = join(b, 'alias'); mkdirSync(actual); link(actual, alias);
  assert.equal(canonicalPath(join(alias, 'new', 'file.txt')), join(realpathSync.native(actual), 'new', 'file.txt'));
});
