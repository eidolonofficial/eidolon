import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listNotes, readNote } from '../src/store.js';

const dir = mkdtempSync(join(tmpdir(), 'shelf-'));
writeFileSync(join(dir, 'first.md'), 'hello');
writeFileSync(join(dir, 'skip.txt'), 'not a note');
test.after(() => rmSync(dir, { recursive: true, force: true }));

test('lists only Markdown files, by name', () => {
  assert.deepEqual(listNotes(dir).map(note => note.name), ['first']);
});

test('reads a note by name', () => {
  assert.equal(readNote(dir, 'first'), 'hello');
});
