import test from 'node:test';
import assert from 'node:assert/strict';
import { page } from '../src/page.js';

const items = Array.from({ length: 25 }, (_, i) => i + 1);

test('the first page starts at the first item', () => {
  assert.equal(page(items)[0], 1);
});

test('a page holds ten items', () => {
  assert.equal(page(items, 2).length, 10);
});

test('a page past the end is empty', () => {
  assert.deepEqual(page(items, 4), []);
});
