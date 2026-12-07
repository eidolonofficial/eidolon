import test from 'node:test';
import assert from 'node:assert/strict';
import { recent } from '../src/recent.js';

const notes = [
  { name: 'c', updated: 30 },
  { name: 'b', updated: 20 },
  { name: 'a', updated: 10 },
];

test('returns at most n notes', () => {
  assert.equal(recent(notes, 2).length, 2);
});

test('gives the newest note first', () => {
  assert.deepEqual(recent(notes, 2).map(note => note.name), ['c', 'b']);
});
